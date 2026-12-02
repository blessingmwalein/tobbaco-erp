import { buildInTransit, isInTransitOverdue, type InTransitRow } from "./shipments.in-transit";

const row = (over: Partial<InTransitRow> & { reference: string }): InTransitRow => ({
  id: over.reference,
  purchase: { id: "p1", reference: "PUR-1" },
  destinationWarehouse: { id: "w1", code: "MAIN", name: "Main" },
  truckRegistration: "ABC1234",
  driverName: "T. Moyo",
  driverPhone: null,
  transporter: null,
  dispatchLocation: null,
  expectedBales: 10,
  expectedMassKg: "1000.5",
  dispatchedAt: new Date("2026-11-10T08:00:00Z"),
  dispatchDate: new Date("2026-11-10T00:00:00Z"),
  expectedArrivalAt: null,
  ...over,
});

describe("isInTransitOverdue", () => {
  it("is never late when no arrival day was given", () => {
    expect(isInTransitOverdue(null, new Date("2030-01-01T00:00:00Z"))).toBe(false);
  });

  it("is not late during the expected day, in Harare time", () => {
    // due 17 Nov (stored 12:00Z); the Harare day ends at 22:00Z
    const due = new Date("2026-11-17T12:00:00Z");
    expect(isInTransitOverdue(due, new Date("2026-11-17T21:59:00Z"))).toBe(false);
  });

  it("is late from the first instant after the expected day ends", () => {
    const due = new Date("2026-11-17T12:00:00Z");
    expect(isInTransitOverdue(due, new Date("2026-11-17T22:00:00Z"))).toBe(true);
    expect(isInTransitOverdue(due, new Date("2026-11-20T08:00:00Z"))).toBe(true);
  });
});

describe("buildInTransit", () => {
  const now = new Date("2026-11-17T08:00:00Z");

  it("is empty with zero totals when nothing is on the road", () => {
    expect(buildInTransit([], now)).toEqual({ summary: { trucks: 0, bales: 0, massKg: "0.0", overdue: 0 }, items: [] });
  });

  it("totals trucks, bales, mass and late trucks", () => {
    const out = buildInTransit(
      [
        row({ reference: "SHP-A", expectedBales: 10, expectedMassKg: "1000.5", expectedArrivalAt: new Date("2026-11-15T12:00:00Z") }),
        row({ reference: "SHP-B", expectedBales: 5, expectedMassKg: "499.6", expectedArrivalAt: new Date("2026-11-20T12:00:00Z") }),
        row({ reference: "SHP-C", expectedBales: 1, expectedMassKg: "0.1" }),
      ],
      now,
    );
    expect(out.summary).toEqual({ trucks: 3, bales: 16, massKg: "1500.2", overdue: 1 });
  });

  it("sums mass without floating point drift", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row({ reference: `S${i}`, expectedMassKg: "0.1" }));
    expect(buildInTransit(rows, now).summary.massKg).toBe("1.0");
  });

  it("lists the longest on the road first, then by reference", () => {
    const out = buildInTransit(
      [
        row({ reference: "SHP-NEW", dispatchedAt: new Date("2026-11-16T08:00:00Z") }),
        row({ reference: "SHP-OLD", dispatchedAt: new Date("2026-11-10T08:00:00Z") }),
        row({ reference: "SHP-OLD2", dispatchedAt: new Date("2026-11-10T08:00:00Z") }),
      ],
      now,
    );
    expect(out.items.map((i) => i.reference)).toEqual(["SHP-OLD", "SHP-OLD2", "SHP-NEW"]);
    expect(out.items[0]!.daysOnTheRoad).toBe(7);
    expect(out.items[2]!.daysOnTheRoad).toBe(1);
  });

  it("falls back to the dispatch date for an imported shipment that has no dispatch moment", () => {
    const [item] = buildInTransit([row({ reference: "SHP-IMP", dispatchedAt: null, dispatchDate: new Date("2026-11-14T00:00:00Z") })], now).items;
    expect(item!.dispatchedAt).toBe("2026-11-13T22:00:00.000Z");
    expect(item!.daysOnTheRoad).toBe(3);
  });
});
