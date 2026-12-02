import { describe, expect, it } from "vitest";
import { buildTicketBarcode } from "@tobacco/shared";
import {
  afterLoading,
  checkCanCancelShipment,
  checkCanDispatchShipment,
  checkCanEditShipment,
  checkCanExportShipment,
  checkEditCapacity,
  checkLoadingScan,
  createBuyerShipmentSchema,
  nextShipmentDefaults,
  parseLoadingBarcode,
  purchaseStatusAfterDispatch,
  remainingOnPurchase,
  shipmentCancelSchema,
  shipmentExportQuerySchema,
  updateBuyerShipmentSchema,
  type LoadingScanFacts,
} from "./shipment-loading";

const UUID = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";
const form = { purchaseId: UUID, destinationWarehouseId: UUID2, truckRegistration: "ab c 1234", driverName: "T. Moyo", driverNationalId: "63-123456 A 12", maxBales: 50 };

describe("createBuyerShipmentSchema — the driver and truck form", () => {
  it("takes the truck, driver and capacity; strips spaces from plates and upper-cases them", () => {
    const r = createBuyerShipmentSchema.parse({ ...form, trailerRegistration: " xy 99 ", driverPhone: " 0771 ", transporter: "", notes: "  " });
    expect(r).toMatchObject({ truckRegistration: "ABC1234", trailerRegistration: "XY99", driverPhone: "0771", maxBales: 50 });
    expect(r.transporter).toBeUndefined(); // an empty optional field is "not given"
    expect(r.notes).toBeUndefined();
  });

  it("needs the truck, driver name, driver national ID and a whole-number capacity of at least 1", () => {
    for (const missing of ["truckRegistration", "driverName", "driverNationalId", "maxBales"] as const) {
      const { [missing]: _drop, ...rest } = form;
      expect(createBuyerShipmentSchema.safeParse(rest).success, missing).toBe(false);
    }
    expect(createBuyerShipmentSchema.safeParse({ ...form, truckRegistration: "   " }).success).toBe(false);
    for (const bad of [0, -3, 1.5, "50", 100_001]) expect(createBuyerShipmentSchema.safeParse({ ...form, maxBales: bad }).success, String(bad)).toBe(false);
    const msg = createBuyerShipmentSchema.safeParse({ ...form, maxBales: 0 });
    expect(!msg.success && msg.error.issues[0]!.message).toBe("Truck capacity must be at least 1 bale");
  });

  it("the purchase and the warehouse must be ids", () => {
    expect(createBuyerShipmentSchema.safeParse({ ...form, purchaseId: "nope" }).success).toBe(false);
    expect(createBuyerShipmentSchema.safeParse({ ...form, destinationWarehouseId: "nope" }).success).toBe(false);
  });

  it("editing a draft may change any detail except the purchase", () => {
    expect(updateBuyerShipmentSchema.parse({ driverName: "New Driver" })).toEqual({ driverName: "New Driver" });
    expect(updateBuyerShipmentSchema.parse({ maxBales: 40, truckRegistration: "a b" })).toMatchObject({ maxBales: 40, truckRegistration: "AB" });
    expect(updateBuyerShipmentSchema.safeParse({ maxBales: 0 }).success).toBe(false);
    expect("purchaseId" in updateBuyerShipmentSchema.parse({ purchaseId: UUID, driverName: "X" })).toBe(false); // ignored, never changed
  });
});

describe("parseLoadingBarcode", () => {
  it("accepts a ticket barcode with a correct check character", () => {
    const code = buildTicketBarcode(1000001);
    expect(parseLoadingBarcode(code)).toEqual({ valid: true, barcode: code });
    expect(parseLoadingBarcode(`  ${code}`).valid).toBe(true);
  });
  it("refuses a wrong check character, a short code and an empty scan", () => {
    const code = buildTicketBarcode(1000001);
    const wrong = code.slice(0, 9) + (code.endsWith("A") ? "B" : "A");
    expect(parseLoadingBarcode(wrong).valid).toBe(false);
    expect(parseLoadingBarcode("123").valid).toBe(false);
    expect(parseLoadingBarcode("").valid).toBe(false);
  });
  it("a check character that IS a blank is real: the canonical barcode keeps it, however the scanner sent it", () => {
    let n = 1;
    while (!buildTicketBarcode(n).endsWith(" ")) n++;
    const withBlank = buildTicketBarcode(n);
    expect(withBlank).toHaveLength(10);
    const viaTen = parseLoadingBarcode(withBlank);
    const viaNine = parseLoadingBarcode(withBlank.slice(0, 9)); // a scanner or a trim drops the trailing blank
    expect(viaTen).toEqual({ valid: true, barcode: withBlank });
    expect(viaNine).toEqual({ valid: true, barcode: withBlank });
  });
});

describe("checkLoadingScan — the order of the refusals", () => {
  const code = buildTicketBarcode(1000001);
  const ok: LoadingScanFacts = {
    shipmentId: "ship-1",
    shipment: { status: "DRAFT", purchaseId: "p1", maxBales: 3, loaded: 1 },
    barcode: code,
    bale: { barcode: code, purchaseId: "p1", status: "EXPECTED", onShipment: null },
  };
  const codeOf = (f: LoadingScanFacts) => checkLoadingScan(f)?.code ?? "OK";

  it("loads a bale of this purchase that is expected, on no shipment, while there is room", () => {
    expect(checkLoadingScan(ok)).toBeNull();
  });

  it("refuses unless the shipment is still being loaded — before anything else", () => {
    for (const status of ["IN_TRANSIT", "CANCELLED", "ARRIVED"]) expect(codeOf({ ...ok, shipment: { ...ok.shipment, status }, barcode: undefined })).toBe("SHIPMENT_NOT_DRAFT");
  });

  it("then a bad barcode (422), an unknown bale (422) and another purchase's bale (422)", () => {
    expect(checkLoadingScan({ ...ok, barcode: undefined, bale: undefined })).toMatchObject({ code: "INVALID_BARCODE", httpStatus: 422 });
    expect(checkLoadingScan({ ...ok, bale: undefined })).toMatchObject({ code: "UNKNOWN_BALE", httpStatus: 422 });
    expect(checkLoadingScan({ ...ok, bale: { ...ok.bale!, purchaseId: "other" } })).toMatchObject({ code: "WRONG_PURCHASE", httpStatus: 422 });
  });

  it("then 'already on this truck' and 'already on shipment X' (409, naming the shipment)", () => {
    expect(checkLoadingScan({ ...ok, bale: { ...ok.bale!, onShipment: { id: "ship-1", reference: "SHP-1" } } })).toMatchObject({ code: "ALREADY_ON_THIS_SHIPMENT", httpStatus: 409, message: `Bale ${code} is already on this truck.` });
    const other = checkLoadingScan({ ...ok, bale: { ...ok.bale!, onShipment: { id: "ship-2", reference: "SHP-MZ-2026-0002" } } });
    expect(other).toMatchObject({ code: "ALREADY_ON_ANOTHER_SHIPMENT", httpStatus: 409 });
    expect(other?.message).toContain("SHP-MZ-2026-0002");
  });

  it("then a bale that is no longer EXPECTED, naming its state", () => {
    const r = checkLoadingScan({ ...ok, bale: { ...ok.bale!, status: "IN_STOCK" } });
    expect(r).toMatchObject({ code: "BALE_NOT_AVAILABLE", httpStatus: 409 });
    expect(r?.message).toContain("in stock");
  });

  it("the truck being full is checked LAST, so a duplicate or foreign bale gets its own, more useful message", () => {
    const full = { ...ok.shipment, loaded: 3 };
    expect(codeOf({ ...ok, shipment: full })).toBe("TRUCK_FULL");
    expect(codeOf({ ...ok, shipment: full, bale: { ...ok.bale!, onShipment: { id: "ship-1", reference: "SHP-1" } } })).toBe("ALREADY_ON_THIS_SHIPMENT");
    expect(codeOf({ ...ok, shipment: full, bale: { ...ok.bale!, purchaseId: "other" } })).toBe("WRONG_PURCHASE");
    expect(checkLoadingScan({ ...ok, shipment: full })?.message).toContain("The truck is full (3 bales)");
  });

  it("capacity at the edges: one seat left loads, no seats left refuses, a shipment without a limit never fills", () => {
    expect(checkLoadingScan({ ...ok, shipment: { ...ok.shipment, loaded: 2 } })).toBeNull(); // max − 1
    expect(codeOf({ ...ok, shipment: { ...ok.shipment, loaded: 3 } })).toBe("TRUCK_FULL"); // max
    expect(codeOf({ ...ok, shipment: { ...ok.shipment, loaded: 4 } })).toBe("TRUCK_FULL"); // already over (should be impossible)
    expect(checkLoadingScan({ ...ok, shipment: { ...ok.shipment, maxBales: null, loaded: 5000 } })).toBeNull(); // imported shipment
  });

  it("afterLoading says when a scan fills the truck", () => {
    expect(afterLoading(1, 3)).toEqual({ loaded: 2, full: false });
    expect(afterLoading(2, 3)).toEqual({ loaded: 3, full: true });
    expect(afterLoading(10, null)).toEqual({ loaded: 11, full: false });
  });
});

describe("state rules", () => {
  it("only a shipment being loaded can be edited, dispatched or cancelled", () => {
    expect(checkCanEditShipment("DRAFT")).toBeNull();
    expect(checkCanEditShipment("IN_TRANSIT")).toBe("Only a shipment that is still being loaded can be edited.");
    expect(checkCanCancelShipment("DRAFT")).toBeNull();
    expect(checkCanCancelShipment("IN_TRANSIT")).toContain("A dispatched shipment is kept");
    expect(checkCanDispatchShipment({ status: "DRAFT", loaded: 1 })).toBeNull();
    expect(checkCanDispatchShipment({ status: "IN_TRANSIT", loaded: 5 })).toBe("Only a shipment that is still being loaded can be dispatched.");
    expect(checkCanDispatchShipment({ status: "DRAFT", loaded: 0 })).toBe("Load at least one bale before dispatching the truck.");
  });

  it("the truck limit cannot be lowered below what is loaded", () => {
    expect(checkEditCapacity(40, 40)).toBeNull();
    expect(checkEditCapacity(41, 40)).toBeNull();
    expect(checkEditCapacity(39, 40)).toBe("The truck limit cannot be below the 40 bales already loaded.");
    expect(checkEditCapacity(0, 1)).toBe("The truck limit cannot be below the 1 bale already loaded.");
  });

  it("a shipment is exported once it has been dispatched, never while loading or after cancellation", () => {
    for (const s of ["IN_TRANSIT", "ARRIVED", "RECEIVING", "CONFIRMED", "ALLOCATED"]) expect(checkCanExportShipment(s), s).toBeNull();
    for (const s of ["DRAFT", "CANCELLED"]) expect(checkCanExportShipment(s), s).toBe("A shipment can be exported once it has been dispatched.");
  });

  it("cancelling needs a reason of 3+ characters; the export format is csv (default) or json", () => {
    expect(shipmentCancelSchema.safeParse({ reason: "no" }).success).toBe(false);
    expect(shipmentCancelSchema.parse({ reason: "  Wrong truck " }).reason).toBe("Wrong truck");
    expect(shipmentExportQuerySchema.parse({}).format).toBe("csv");
    expect(shipmentExportQuerySchema.parse({ format: "json" }).format).toBe("json");
    expect(shipmentExportQuerySchema.safeParse({ format: "xml" }).success).toBe(false);
  });
});

describe("the purchase: splitting the rest onto another shipment", () => {
  it("what is left is the purchase total less everything on a draft or dispatched shipment (never negative)", () => {
    expect(remainingOnPurchase(100, 50)).toBe(50);
    expect(remainingOnPurchase(100, 100)).toBe(0);
    expect(remainingOnPurchase(100, 120)).toBe(0);
  });

  it("the purchase is Partially dispatched until every bale is on a dispatched shipment (100 bought, truck of 50)", () => {
    expect(purchaseStatusAfterDispatch("NOT_STARTED", 50, 100)).toBe("PARTIALLY_DISPATCHED");
    expect(purchaseStatusAfterDispatch("PARTIALLY_DISPATCHED", 99, 100)).toBe("PARTIALLY_DISPATCHED");
    expect(purchaseStatusAfterDispatch("PARTIALLY_DISPATCHED", 100, 100)).toBe("IN_PROGRESS"); // the second truck of 50 leaves
    expect(purchaseStatusAfterDispatch("NOT_STARTED", 100, 100)).toBe("IN_PROGRESS");
  });

  it("a truck leaving after receiving has begun never moves the purchase backwards", () => {
    for (const current of ["IN_PROGRESS", "PARTIALLY_RECEIVED", "PARTIAL", "COMPLETE"]) {
      expect(purchaseStatusAfterDispatch(current, 50, 100), current).toBe(current);
      expect(purchaseStatusAfterDispatch(current, 100, 100), current).toBe(current);
    }
  });

  it("the next shipment keeps the purchase, warehouse, location and transporter, and leaves the truck and driver to be entered", () => {
    expect(nextShipmentDefaults({ purchaseId: "p1", destinationWarehouseId: "w1", dispatchLocation: "Floor gate 2", transporter: "Fast Haulage" })).toEqual({ purchaseId: "p1", destinationWarehouseId: "w1", dispatchLocation: "Floor gate 2", transporter: "Fast Haulage" });
    expect(nextShipmentDefaults({ purchaseId: "p1", destinationWarehouseId: "w1" })).toEqual({ purchaseId: "p1", destinationWarehouseId: "w1", dispatchLocation: "", transporter: "" });
  });
});
