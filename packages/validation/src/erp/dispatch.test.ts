import { describe, expect, it } from "vitest";
import {
  SHIPMENT_FILE_COLUMNS,
  checkBaleForDispatch,
  checkCanCancel,
  checkCanFinishLoading,
  checkCanPost,
  checkCanRemove,
  checkCanReset,
  checkCanScan,
  dispatchId,
  dispatchRef,
  dispatchReasonBodySchema,
  dispatchScope,
  refusalText,
  shipmentCsv,
  shipmentFilename,
  shipmentRows,
  type DispatchBaleFacts,
} from "./dispatch";

const facts = (over: Partial<DispatchBaleFacts> = {}, bale: Partial<NonNullable<DispatchBaleFacts["bale"]>> = {}): DispatchBaleFacts => ({
  barcode: " 1000001013 ",
  bale: { ticketBarcode: "1000001013", scaleBarcode: "2609170001", saleReleased: true, buyerPackingWarehouse: "CURVERID", onNote: null, saleCode: null, ...bale },
  note: { id: "fldn-1", warehouseCode: "CURVERID" },
  rejectedSaleCodes: ["RO", "RH", "CO"],
  ...over,
});

describe("checkBaleForDispatch — the refusals, in order", () => {
  it("accepts a bale of a released sale, bought by a buyer who packs at this warehouse", () => {
    expect(checkBaleForDispatch(facts())).toBeNull();
  });

  it("an unknown ticket is 'cannot find the bale', echoing what was typed (trimmed)", () => {
    expect(checkBaleForDispatch(facts({ bale: undefined }))).toEqual({ key: "DISPATCH_NOT_FOUND_BALE", params: { barcode: "1000001013" } });
  });

  it("a bale already on another note is refused, naming that note; on THIS note it is only fine when re-checking at posting", () => {
    const other = { id: "fldn-2", ref: "FLDN/2026/09/0002" };
    expect(checkBaleForDispatch(facts({}, { onNote: other }))).toEqual({ key: "DISPATCH_ALREADY_ON_NOTE", params: { barcode: "1000001013", ref: "FLDN/2026/09/0002" } });
    const here = { id: "fldn-1", ref: "FLDN/2026/09/0001" };
    expect(checkBaleForDispatch(facts({}, { onNote: here }))).toMatchObject({ key: "DISPATCH_ALREADY_ON_NOTE" }); // scanning it twice
    expect(checkBaleForDispatch(facts({ allowOnThisNote: true }, { onNote: here }))).toBeNull();
    expect(checkBaleForDispatch(facts({ allowOnThisNote: true }, { onNote: other }))).toMatchObject({ key: "DISPATCH_ALREADY_ON_NOTE" });
  });

  it("then the sale must be released, then the sale code must not be a rejected one, then the buyer must pack here", () => {
    expect(checkBaleForDispatch(facts({}, { saleReleased: false }))).toEqual({ key: "DISPATCH_NOT_RELEASED", params: { barcode: "1000001013" } });
    expect(checkBaleForDispatch(facts({}, { saleCode: " ro " }))).toEqual({ key: "DISPATCH_REJECTED_CODE", params: { barcode: "1000001013", code: "RO" } });
    expect(checkBaleForDispatch(facts({}, { saleCode: "XY" }))).toBeNull(); // a sale code that is not a rejected one does not block
    expect(checkBaleForDispatch(facts({}, { buyerPackingWarehouse: "OTHERWH" }))).toEqual({ key: "DISPATCH_WRONG_WAREHOUSE", params: { barcode: "1000001013", warehouse: "OTHERWH" } });
    expect(checkBaleForDispatch(facts({}, { buyerPackingWarehouse: null }))).toMatchObject({ key: "DISPATCH_WRONG_WAREHOUSE", params: { warehouse: "no warehouse set" } });
    // several things wrong at once: the first rule in the order wins
    expect(checkBaleForDispatch(facts({}, { saleReleased: false, saleCode: "RO", buyerPackingWarehouse: "X" }))).toMatchObject({ key: "DISPATCH_NOT_RELEASED" });
  });

  it("falls back to the scale barcode when the bale has no ticket barcode", () => {
    expect(checkBaleForDispatch(facts({}, { ticketBarcode: null, saleReleased: false }))).toMatchObject({ params: { barcode: "2609170001" } });
  });

  it("the refusal reads as the catalogue's sentence", () => {
    const f = checkBaleForDispatch(facts({}, { saleReleased: false }))!;
    expect(refusalText(f)).toBe("Bale '1000001013' cannot be dispatched: its sale has not been released yet.");
  });
});

describe("numbering", () => {
  it("builds FLDN/yyyy/mm/nnnn with a counter per month", () => {
    expect(dispatchRef("2026-09-17", 1)).toBe("FLDN/2026/09/0001");
    expect(dispatchRef("2026-11-02", 123)).toBe("FLDN/2026/11/0123");
    expect(dispatchScope("2026-09-17")).toBe("2026-09");
    expect(dispatchId("2026-09-17", 7)).toBe("fldn-202609-0007");
  });
});

describe("state rules", () => {
  it("bales are scanned on and removed only on a draft note", () => {
    expect(checkCanScan("DRAFT")).toBeNull();
    expect(checkCanScan("POSTED")).toBe("Bales can only be scanned onto a draft dispatch note.");
    expect(checkCanRemove("DRAFT")).toBeNull();
    expect(checkCanRemove("POSTED")).toEqual({ key: "DISPATCH_REMOVE_ONLY_DRAFT" });
    expect(checkCanRemove("CANCELLED")).toEqual({ key: "DISPATCH_REMOVE_ONLY_DRAFT" });
  });

  it("'Done' needs a draft note with at least one bale", () => {
    expect(checkCanFinishLoading({ state: "DRAFT", baleCount: 3 })).toBeNull();
    expect(checkCanFinishLoading({ state: "POSTED", baleCount: 3 })).toBe("Only a draft dispatch note can be marked as loaded.");
    expect(checkCanFinishLoading({ state: "DRAFT", baleCount: 0 })).toBe("Scan at least one bale before marking the load as done.");
  });

  it("posting needs, in order: a draft, a bale, 'Done' (or an explicit confirm), and every bale still valid", () => {
    const ok = { state: "DRAFT" as const, baleCount: 2, loadingDone: true, problems: [] as string[] };
    expect(checkCanPost(ok)).toBeNull();
    expect(checkCanPost({ ...ok, state: "POSTED" })).toBe("Only a draft dispatch note can be posted.");
    expect(checkCanPost({ ...ok, baleCount: 0 })).toBe("Add at least one bale before posting the dispatch note.");
    expect(checkCanPost({ ...ok, loadingDone: false })).toBe("Click Done when the truck is loaded, then post the dispatch note.");
    expect(checkCanPost({ ...ok, loadingDone: false, confirmWithoutDone: true })).toBeNull();
    expect(checkCanPost({ ...ok, problems: ["Bale 'A' cannot be dispatched: …"] })).toBe("The dispatch note is not valid: Bale 'A' cannot be dispatched: …");
    expect(checkCanPost({ ...ok, problems: ["one", "two", "three"] })).toBe("The dispatch note is not valid: one (+2 more)");
  });

  it("only a draft note can be cancelled; only a posted note without a shipment file can be reset (UQ-12)", () => {
    expect(checkCanCancel("DRAFT")).toBeNull();
    expect(checkCanCancel("POSTED")).toContain("Posted notes are kept");
    expect(checkCanReset("POSTED", false)).toBeNull();
    expect(checkCanReset("POSTED", true)).toContain("shipment file was already generated");
    expect(checkCanReset("DRAFT", false)).toBe("Only a posted dispatch note can be reset to draft.");
  });
});

describe("the shipment file", () => {
  const bale = { buyerCode: "JM", ticketBarcode: "1000001013", scaleBarcode: "2609170001", growerNo: "V100060", lot: "12/3", group: 2, mass: 84.5, timbGrade: "11OF", buyerGrade: "12OF", priceCents: 250 };
  it("has the 13 columns, one row per bale, blanks where a value is missing", () => {
    expect(SHIPMENT_FILE_COLUMNS).toHaveLength(13);
    const rows = shipmentRows({ ref: "FLDN/2026/09/0001", dispatchDate: "2026-09-17", warehouseCode: "CURVERID" }, [bale, { ...bale, buyerCode: null, timbGrade: null, priceCents: null }]);
    expect(rows[0]).toEqual(["FLDN/2026/09/0001", "2026-09-17", "CURVERID", "JM", "1000001013", "2609170001", "V100060", "12/3", "2", "84.5", "11OF", "12OF", "250"]);
    expect(rows[1]).toEqual(["FLDN/2026/09/0001", "2026-09-17", "CURVERID", "", "1000001013", "2609170001", "V100060", "12/3", "2", "84.5", "", "12OF", ""]);
  });
  it("is quoted as RFC 4180 CSV and ends every row with CRLF", () => {
    const text = shipmentCsv([["a,b", "c"]]);
    expect(text.startsWith("Dispatch_Reference,Dispatch_Date,")).toBe(true);
    expect(text.endsWith('"a,b",c\r\n')).toBe(true);
  });
  it("never overwrites an earlier file: the first is plain, later ones carry a version", () => {
    expect(shipmentFilename("FLDN/2026/09/0001", 0)).toBe("FLDN_2026_09_0001.csv");
    expect(shipmentFilename("FLDN/2026/09/0001", 1)).toBe("FLDN_2026_09_0001_v2.csv");
    expect(shipmentFilename("FLDN/2026/09/0001", 2)).toBe("FLDN_2026_09_0001_v3.csv");
  });
});

describe("request schemas", () => {
  it("cancel and reset need a reason of 3+ characters", () => {
    expect(dispatchReasonBodySchema.safeParse({ reason: "no" }).success).toBe(false);
    expect(dispatchReasonBodySchema.parse({ reason: "  Wrong truck " }).reason).toBe("Wrong truck");
  });
});
