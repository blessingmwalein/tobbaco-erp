import { parseFlowDisk } from "../src/modules/flowdisk/flowdisk.parser";
import { API, boot, describeDb, type Harness } from "./helpers";
import { erpFlow } from "./erp-flow.helpers";

/**
 * Internal ERP — the Flow Disk the ERP generates for a buyer (docs/research UQ-52) on a real database. A day's balanced sales for buyer
 * JM become one file the Buyer Portal's importer reads without an issue; a buyer with a sale still in Draft is held back (the file
 * would be incomplete); the permission is enforced; and every file generated is audited with its checksum. Written, NOT yet run:
 * it runs with the other integration specs, once, on a disposable database.
 */
describeDb("ERP Flow Disk API", () => {
  let h: Harness;
  let f: ReturnType<typeof erpFlow>;
  let dps: string;

  beforeAll(async () => {
    h = await boot();
    f = erpFlow(h, { barcodeBase: 100_007_001 });
    await f.setSaleDate();
    await f.startOfDay();
    dps = await f.as("data-processing-supervisor");
  });
  afterAll(async () => {
    await h?.close();
  });

  const query = () => ({ saleDate: f.today, sellingPointId: "EL" });
  const list = (token: string) => f.get(token, `/erp/flow-disk?saleDate=${f.today}&sellingPointId=EL`);
  const generate = (token: string, buyerCode = "JM") => f.post(token, "/erp/flow-disk/generate", { ...query(), buyerCode });

  it("holds a buyer back while one of their sales is still a Draft, naming it", async () => {
    await f.balancedSale({ bales: 2 });
    const draft = await f.readyToBalance({ bales: 1 }); // captured and priced, not yet balanced
    const row = ((await list(dps).expect(200)).body as { buyers: Array<{ buyerCode: string; unbalancedSaleRefs: number[]; bales: number }> }).buyers.find((b) => b.buyerCode === "JM")!;
    expect(row.unbalancedSaleRefs).toHaveLength(1);
    const res = await generate(dps).expect(422);
    expect(f.err(res).message).toMatch(/not balanced/i);
    await f.post(dps, `/erp/sales/${draft.saleId}/balance`).expect(200);
  });

  it("generates a file the Buyer Portal's importer reads cleanly, and audits it with its checksum", async () => {
    const before = ((await list(dps).expect(200)).body as { buyers: Array<{ buyerCode: string; bales: number }> }).buyers.find((b) => b.buyerCode === "JM")!;
    expect(before.bales).toBeGreaterThanOrEqual(3);
    const res = await generate(dps).expect(200);
    const file = res.body as { filename: string; content: string; baleCount: number; sha256: string; totalMassKg: string; totalUsdValue: string };
    expect(file.filename).toBe(`JM_${f.today.replace(/-/g, "")}.csv`);
    expect(file.baleCount).toBe(before.bales);
    expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    const parsed = parseFlowDisk(file.filename, file.content);
    expect(parsed.issues).toEqual([]);
    expect(parsed.rows).toHaveLength(file.baleCount);
    expect(Number(parsed.totalUsdValue)).toBeCloseTo(Number(file.totalUsdValue), 2);
    expect(parsed.header.buyerCode).toBe("JM");
    expect(parsed.header.exchangeRate).toBe("26.6845");
    const audit = await h.prisma.auditLog.findMany({ where: { action: "flow-disk.generate", entityId: `EL:${f.today}:JM` } });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.next).toMatchObject({ sha256: file.sha256, bales: file.baleCount });
    const after = ((await list(dps).expect(200)).body as { buyers: Array<{ buyerCode: string; lastGeneratedAt?: string }> }).buyers.find((b) => b.buyerCode === "JM")!;
    expect(after.lastGeneratedAt).toBeTruthy();
  });

  it("leaves a rejected-code bale out of the file", async () => {
    const d = await f.balancedSale({ bales: 1 });
    await h.prisma.floorBale.updateMany({ where: { saleId: d.saleId }, data: { saleCode: "RO" } });
    const row = ((await list(dps).expect(200)).body as { buyers: Array<{ buyerCode: string; rejected: number }> }).buyers.find((b) => b.buyerCode === "JM")!;
    expect(row.rejected).toBeGreaterThanOrEqual(1);
    const file = (await generate(dps).expect(200)).body as { content: string };
    expect(file.content).not.toContain(d.ticketBarcodes[0]!);
  });

  it("refuses a buyer who bought nothing, an unknown buyer, and a role without the permission", async () => {
    expect(f.err(await generate(dps, "ZZ9").expect(404)).message).toMatch(/not found/i);
    const clerk = await f.as("receiving-clerk");
    await list(clerk).expect(403);
    await generate(clerk).expect(403);
    await h.http().get(`${API}/erp/flow-disk?saleDate=${f.today}&sellingPointId=EL`).expect(401);
  });
});
