import { DEFAULT_FLOOR_WINDOW_DAYS, workingWindow } from "./working-window";

describe("workingWindow", () => {
  it("counts today as day one", () => {
    expect(workingWindow("2026-12-16", 1).fromDay).toBe("2026-12-16");
    expect(workingWindow("2026-12-16", 7).fromDay).toBe("2026-12-10");
  });

  it("crosses month and year ends", () => {
    expect(workingWindow("2027-01-03", 7).fromDay).toBe("2026-12-28");
    expect(workingWindow("2028-03-02", 5).fromDay).toBe("2028-02-27"); // 2028 is a leap year
  });

  it("gives a DATE-column bound at midnight UTC and a timestamp bound at midnight in Harare (UTC+2)", () => {
    const w = workingWindow("2026-12-16", 7);
    expect(w.fromDate.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(w.fromInstant.toISOString()).toBe("2026-12-09T22:00:00.000Z");
  });

  it("falls back to the default for a length that makes no sense", () => {
    for (const bad of [0, -3, 2.5, Number.NaN]) expect(workingWindow("2026-12-16", bad).days).toBe(DEFAULT_FLOOR_WINDOW_DAYS);
  });
});
