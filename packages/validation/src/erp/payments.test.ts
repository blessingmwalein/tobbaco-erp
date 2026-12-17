import { describe, expect, it } from "vitest";
import {
  BANK_CSV_COLUMNS,
  bankCsvRows,
  checkConfirmation,
  checkFailure,
  confirmPaymentBodySchema,
  deriveScheduleStatus,
  generateScheduleBodySchema,
  planPaymentSchedule,
  saleNetCents,
  submittableLines,
  toCsvText,
  type BankAccountInfo,
  type PlanScheduleInput,
} from "./payments";
import { saveBankAccountSchema } from "./registers";

const acct = (n: string): BankAccountInfo => ({ accountName: `Acct ${n}`, accountNo: `ACC${n}`, bankCode: "BC", bankName: "Demo Bank", branchCode: "010" });
const plan = (over: Partial<PlanScheduleInput> = {}) =>
  planPaymentSchedule({
    invoicesDate: "2026-09-17",
    batchNo: 0,
    currency: "USD",
    localCurrency: "ZWL",
    hasReceivingSaleDate: true,
    startOfDay: { exchangeRate: "26.6845" },
    candidateSales: [
      { id: "s1", growerNo: "V100060", payBatchNo: 1001, netCents: 50_000 },
      { id: "s2", growerNo: "V100061", payBatchNo: 1001, netCents: 30_000 },
    ],
    existing: [],
    accounts: new Map([["V100060", acct("60")], ["V100061", acct("61")]]),
    growerNames: new Map([["V100060", "Chengetai Chingoma"], ["V100061", "Farai Ngapasare"]]),
    settings: { debitAccount: "DEBIT-1", companyName: "Ethical Floor", transactionType: "CREDIT" },
    ...over,
  });

describe("deriveScheduleStatus", () => {
  it("is Paid only when every line is, Partially paid when some are, then Submitted, Failed, else Generated", () => {
    expect(deriveScheduleStatus([])).toBe("GENERATED");
    expect(deriveScheduleStatus(["PAID", "PAID"])).toBe("PAID");
    expect(deriveScheduleStatus(["PAID", "PENDING"])).toBe("PARTIALLY_PAID");
    expect(deriveScheduleStatus(["PAID", "FAILED"])).toBe("PARTIALLY_PAID");
    expect(deriveScheduleStatus(["SUBMITTED", "PENDING"])).toBe("SUBMITTED");
    expect(deriveScheduleStatus(["FAILED", "FAILED"])).toBe("FAILED");
    expect(deriveScheduleStatus(["FAILED", "PENDING"])).toBe("GENERATED");
    expect(deriveScheduleStatus(["PENDING"])).toBe("GENERATED");
  });
});

describe("saleNetCents", () => {
  it("is the gross value less every deduction", () => {
    expect(saleNetCents(100_000, [2100, 1250, 500])).toBe(96_150);
    expect(saleNetCents(100, [])).toBe(100);
    expect(saleNetCents(100, [150])).toBe(-50);
  });
});

describe("planPaymentSchedule — a USD schedule", () => {
  it("makes one schedule per unpaid pay batch with a line per grower, numbered and referenced as the mock does", () => {
    const r = plan();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.schedules).toHaveLength(1);
    const s = r.schedules[0]!;
    expect(s).toMatchObject({ id: "psch-1001-usd", ref: "PSCH-1001-USD", payBatchNo: 1001, csvFilename: "payment_schedule_1001_USD.csv", excluded: [] });
    expect(s.lines.map((l) => [l.id, l.growerNo, l.amountCents, l.transactionId])).toEqual([
      ["pline-1001-usd-1", "V100060", 50_000, "1001-USD-1"],
      ["pline-1001-usd-2", "V100061", 30_000, "1001-USD-2"],
    ]);
    expect(s.lines[0]).toMatchObject({ beneficiary: "Acct 60", creditAccount: "ACC60", debitAccount: "DEBIT-1", companyName: "Ethical Floor", transactionType: "CREDIT", batchReference: "1001", transactionDate: "2026-09-17", bank: "Demo Bank", bankCode: "BC", branchCode: "010" });
  });

  it("adds up a grower's sales within a pay batch into one line", () => {
    const r = plan({ candidateSales: [{ id: "a", growerNo: "V100060", payBatchNo: 1001, netCents: 10_000 }, { id: "b", growerNo: "V100060", payBatchNo: 1001, netCents: 5_500 }] });
    expect(r.ok && r.schedules[0]!.lines.map((l) => l.amountCents)).toEqual([15_500]);
  });

  it("leaves out a grower with no bank account in that currency, or whose net is not above zero, and says why", () => {
    const r = plan({
      candidateSales: [
        { id: "a", growerNo: "V100060", payBatchNo: 1001, netCents: 50_000 },
        { id: "b", growerNo: "V100061", payBatchNo: 1001, netCents: 30_000 },
        { id: "c", growerNo: "V100062", payBatchNo: 1001, netCents: 0 },
      ],
      accounts: new Map([["V100060", acct("60")], ["V100062", acct("62")]]),
      growerNames: new Map([["V100061", "Farai Ngapasare"]]),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.schedules[0]!.lines.map((l) => l.growerNo)).toEqual(["V100060"]);
    expect(r.excluded).toEqual([
      { growerNo: "V100061", name: "Farai Ngapasare", reason: "No USD bank account on file", payBatchNo: 1001 },
      { growerNo: "V100062", name: "V100062", reason: "Net payout is zero or negative", payBatchNo: 1001 },
    ]);
  });

  it("refuses a schedule that would hold nothing but the header row (Manual 08 open item 2)", () => {
    const r = plan({ accounts: new Map() });
    expect(r).toEqual({ ok: false, refusal: { text: expect.stringContaining("would only contain the header row") } });
  });
});

describe("planPaymentSchedule — a local-currency schedule", () => {
  it("converts the USD net at the Start-of-Day rate, half-up to whole cents (UQ-04, unverified)", () => {
    const r = plan({ currency: "ZWL", accounts: new Map([["V100060", acct("60")], ["V100061", acct("61")]]), candidateSales: [{ id: "a", growerNo: "V100060", payBatchNo: 1001, netCents: 49_943 }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.schedules[0]).toMatchObject({ id: "psch-1001-zwl", ref: "PSCH-1001-ZWL" });
    expect(r.schedules[0]!.lines[0]!.amountCents).toBe(1_332_704); // 49 943 × 26.6845 = 1 332 703.98 → 1 332 704
  });

  it("rounds a half up", () => {
    const r = plan({ currency: "ZWL", startOfDay: { exchangeRate: "0.5" }, accounts: new Map([["V100060", acct("60")]]), candidateSales: [{ id: "a", growerNo: "V100060", payBatchNo: 1, netCents: 5 }] });
    expect(r.ok && r.schedules[0]!.lines[0]!.amountCents).toBe(3);
  });
});

describe("planPaymentSchedule — the documented checks, in order", () => {
  it("only USD and the local currency", () => {
    expect(plan({ currency: "EUR" })).toEqual({ ok: false, refusal: { text: "Currency must be USD or ZWL." } });
  });
  it("then the receiving sale date, then Start of Day, then something unpaid", () => {
    expect(plan({ hasReceivingSaleDate: false, startOfDay: null })).toEqual({ ok: false, refusal: { key: "PAY_NO_SALE_DATE" } });
    expect(plan({ startOfDay: null })).toEqual({ ok: false, refusal: { key: "PAY_NO_SOD" } });
    expect(plan({ candidateSales: [] })).toEqual({ ok: false, refusal: { key: "PAY_NO_UNPAID" } });
  });
  it("duplicate schedules are refused for a named batch, and skipped when every batch is asked for", () => {
    const existing = [{ payBatchNo: 1001, currency: "USD", status: "GENERATED" as const, ref: "PSCH-1001-USD" }];
    expect(plan({ batchNo: 1001, existing })).toEqual({ ok: false, refusal: { text: expect.stringContaining("already exists (PSCH-1001-USD)") } });
    expect(plan({ batchNo: 0, existing })).toEqual({ ok: false, refusal: { key: "PAY_NO_UNPAID" } }); // nothing left that is unscheduled
    // a Failed schedule does not count: the batch can be scheduled again; another currency's schedule does not count either
    expect(plan({ batchNo: 1001, existing: [{ ...existing[0]!, status: "FAILED" }] }).ok).toBe(true);
    expect(plan({ batchNo: 1001, existing: [{ ...existing[0]!, currency: "ZWL" }] }).ok).toBe(true);
  });
  it("a schedule generated again after a Failed one gets its own id, reference, file name and bank transaction ids (they are unique)", () => {
    const failed = { payBatchNo: 1001, currency: "USD", status: "FAILED" as const, ref: "PSCH-1001-USD" };
    const first = plan({ batchNo: 1001 });
    const second = plan({ batchNo: 1001, existing: [failed] });
    const third = plan({ batchNo: 1001, existing: [failed, { ...failed, ref: "PSCH-1001-USD-R2" }] });
    if (!first.ok || !second.ok || !third.ok) throw new Error("expected three plans");
    expect(first.schedules[0]).toMatchObject({ id: "psch-1001-usd", ref: "PSCH-1001-USD", csvFilename: "payment_schedule_1001_USD.csv" });
    expect(second.schedules[0]).toMatchObject({ id: "psch-1001-usd-r2", ref: "PSCH-1001-USD-R2", csvFilename: "payment_schedule_1001_USD_r2.csv" });
    expect(third.schedules[0]!.ref).toBe("PSCH-1001-USD-R3");
    const ids = [first, second, third].flatMap((p) => p.schedules[0]!.lines.map((l) => l.id));
    expect(new Set(ids).size).toBe(ids.length);
    const txIds = [first, second, third].flatMap((p) => p.schedules[0]!.lines.map((l) => l.transactionId));
    expect(new Set(txIds).size).toBe(txIds.length);
    expect(second.schedules[0]!.lines[0]!.id).toMatch(/-1$/); // the line sequence is still the last segment
  });
  it("with several pay batches, schedules the unscheduled ones in order and skips the scheduled", () => {
    const candidateSales = [
      { id: "a", growerNo: "V100060", payBatchNo: 1002, netCents: 100 },
      { id: "b", growerNo: "V100060", payBatchNo: 1001, netCents: 100 },
      { id: "c", growerNo: "V100060", payBatchNo: 1003, netCents: 100 },
    ];
    const r = plan({ candidateSales, existing: [{ payBatchNo: 1002, currency: "USD", status: "PAID", ref: "PSCH-1002-USD" }] });
    expect(r.ok && r.schedules.map((s) => s.payBatchNo)).toEqual([1001, 1003]);
    expect(plan({ candidateSales, batchNo: 1003 }).ok && (plan({ candidateSales, batchNo: 1003 }) as { schedules: unknown[] }).schedules).toHaveLength(1);
  });
  it("all or nothing: if any batch would be empty, no schedule is made", () => {
    const r = plan({ candidateSales: [{ id: "a", growerNo: "V100060", payBatchNo: 1001, netCents: 100 }, { id: "b", growerNo: "V999999", payBatchNo: 1002, netCents: 100 }] });
    expect(r).toEqual({ ok: false, refusal: { text: expect.stringContaining("pay batch 1002") } });
  });
});

describe("the bank file", () => {
  const line = { transactionType: "CREDIT", beneficiary: "Chengetai, Chingoma", currency: "USD", creditAccount: "ACC60", transactionDate: "2026-09-17", amountCents: 49_943, debitAccount: "D1", companyName: 'Ethical "Floor"', batchReference: "1001", transactionId: "1001-USD-1", bankCode: "BC", bank: "Demo Bank", branchCode: "010" };
  it("has the 13 documented columns, in order, and amounts as decimals", () => {
    expect(BANK_CSV_COLUMNS).toHaveLength(13);
    expect(BANK_CSV_COLUMNS[0]).toBe("Transaction_Type");
    expect(BANK_CSV_COLUMNS[12]).toBe("Branch_Code");
    expect(bankCsvRows([line])[0]).toEqual(["CREDIT", "Chengetai, Chingoma", "USD", "ACC60", "2026-09-17", "499.43", "D1", 'Ethical "Floor"', "1001", "1001-USD-1", "BC", "Demo Bank", "010"]);
  });
  it("quotes a cell with a comma, quote or line break, doubling quotes, and ends every row with CRLF (RFC 4180)", () => {
    const text = toCsvText(["a", "b"], [["x,y", 'say "hi"'], ["line\nbreak", "plain"]]);
    expect(text).toBe('a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak",plain\r\n');
  });
});

describe("submitting", () => {
  it("only Pending and Failed lines can be (mock-)submitted", () => {
    const lines = [{ status: "PENDING" as const }, { status: "SUBMITTED" as const }, { status: "PAID" as const }, { status: "FAILED" as const }];
    expect(submittableLines(lines).map((l) => l.status)).toEqual(["PENDING", "FAILED"]);
  });
});

describe("checkConfirmation — the only way a line becomes paid", () => {
  const line = { status: "SUBMITTED" as const, amountCents: 49_943, currency: "USD" };
  it("accepts the exact scheduled amount with a fresh reference of 3+ characters", () => {
    expect(checkConfirmation(line, "  CP-12345 ", "499.43", false)).toEqual({ ok: true, cents: 49_943, reference: "CP-12345" });
    expect(checkConfirmation(line, "ABC", "499.430", false)).toMatchObject({ ok: true });
  });
  it("refuses, in the manual's order: already paid, short reference, bad amount, wrong amount, reused reference", () => {
    const msg = (l: typeof line, ref: string, amt: string, used: boolean) => {
      const r = checkConfirmation(l, ref, amt, used);
      return r.ok ? "OK" : r.message;
    };
    expect(msg({ ...line, status: "PAID" as never }, "X", "bad", true)).toBe("This payment is already confirmed.");
    expect(msg(line, "ab", "bad", true)).toBe("Bank/CloudPay confirmation reference is required (at least 3 characters).");
    expect(msg(line, "ABC", "four", true)).toBe("Amount must be a decimal like 499.43.");
    expect(msg(line, "ABC", "499.42", true)).toBe("Confirmed amount 499.42 does not match the scheduled amount 499.43 USD. Record a failure or check the bank confirmation.");
    expect(msg(line, "ABC", "499.43", true)).toBe("Confirmation reference ABC has already been used for another payment.");
  });
  it("a negative or malformed amount never confirms", () => {
    for (const bad of ["-499.43", "499,43", "", "4.9943e2"]) expect(checkConfirmation(line, "ABC", bad, false).ok).toBe(false);
  });
});

describe("checkFailure", () => {
  it("a confirmed payment cannot be marked failed; a reason of 3+ characters is needed", () => {
    expect(checkFailure({ status: "PAID" }, "bank returned it")).toEqual({ ok: false, message: "A confirmed payment cannot be marked failed. Record a correction instead." });
    expect(checkFailure({ status: "SUBMITTED" }, " no")).toEqual({ ok: false, message: "A failure reason is required (at least 3 characters)." });
    expect(checkFailure({ status: "SUBMITTED" }, "  Account closed ")).toEqual({ ok: true, reason: "Account closed" });
  });
});

describe("request schemas and the bank-file safety rule", () => {
  it("generate: the currency is upper-cased and the date must be real", () => {
    expect(generateScheduleBodySchema.parse({ invoicesDate: "2026-09-17", sellingPointId: "EL", batchNo: 0, currency: " usd " }).currency).toBe("USD");
    expect(generateScheduleBodySchema.safeParse({ invoicesDate: "2026-02-30", sellingPointId: "EL", batchNo: 0, currency: "USD" }).success).toBe(false);
    expect(generateScheduleBodySchema.safeParse({ invoicesDate: "2026-09-17", sellingPointId: "EL", batchNo: -1, currency: "USD" }).success).toBe(false);
    expect(confirmPaymentBodySchema.safeParse({ reference: "CP-1", amount: "1.00" }).success).toBe(true);
  });
  it("a bank or account name that would run as a spreadsheet formula is refused", () => {
    const ok = { growerNo: "V100060", currency: "USD", bankName: "Demo Bank", bankCode: "BC", branchCode: "010", accountNo: "123456789", accountName: "C CHINGOMA" };
    expect(saveBankAccountSchema.safeParse(ok).success).toBe(true);
    for (const bad of ["=HYPERLINK(\"http://x\")", "+1+1", "-2", "@SUM(A1)", "  =cmd"]) {
      expect(saveBankAccountSchema.safeParse({ ...ok, accountName: bad }).success).toBe(false);
      expect(saveBankAccountSchema.safeParse({ ...ok, bankName: bad }).success).toBe(false);
    }
    expect(saveBankAccountSchema.safeParse({ ...ok, accountName: "A-B = C" }).success).toBe(true); // only a LEADING character matters
  });
});
