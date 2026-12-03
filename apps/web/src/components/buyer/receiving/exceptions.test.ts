import { describe, expect, it } from "vitest";
import { canConfirmSession, DEFAULT_CLOSE_NOTE, exceptionKindLabel, exceptionsHeading, openExceptionsOf } from "./exceptions";

describe("receiving exceptions", () => {
  it("names what happened in words, and still says something for a kind it does not know", () => {
    expect(exceptionKindLabel("WRONG_PURCHASE")).toBe("Not on this purchase");
    expect(exceptionKindLabel("INVALID_BARCODE")).toBe("Barcode not valid");
    expect(exceptionKindLabel("SOME_NEW_KIND")).toBe("Some new kind");
    expect(exceptionKindLabel("")).toBe("Rejected scan");
  });

  it("only open exceptions are listed as still to close", () => {
    const rows = [{ id: "a", status: "OPEN" }, { id: "b", status: "RESOLVED" }, { id: "c", status: "OPEN" }];
    expect(openExceptionsOf(rows).map((r) => r.id)).toEqual(["a", "c"]);
    expect(openExceptionsOf(undefined)).toEqual([]);
  });

  it("a session can be confirmed once nothing is unresolved: closed wrong scans no longer block it", () => {
    expect(canConfirmSession({ status: "OPEN", missingBales: 0, openExceptions: 0 })).toBe(true);
    expect(canConfirmSession({ status: "OPEN", missingBales: 0, openExceptions: 2 })).toBe(false); // still open
    expect(canConfirmSession({ status: "OPEN", missingBales: 1, openExceptions: 0 })).toBe(false); // a bale not yet received
    expect(canConfirmSession({ status: "CONFIRMED", missingBales: 0, openExceptions: 0 })).toBe(false); // already confirmed
  });

  it("the heading counts what is left, and a note is always offered", () => {
    expect(exceptionsHeading(1)).toBe("1 scan needs closing before this session can be confirmed");
    expect(exceptionsHeading(3)).toBe("3 scans need closing before this session can be confirmed");
    expect(DEFAULT_CLOSE_NOTE.length).toBeGreaterThan(10);
  });
});
