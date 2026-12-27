import { describe, expect, it } from "vitest";
import { averageCost, trend, verdict } from "@/lib/campaign-verdict";

const w = (n: number) => Array(8).fill(n);

describe("campaign verdict", () => {
  it("averages cost over all rows", () => {
    expect(averageCost([{ spend: 100, results: 10 }, { spend: 300, results: 10 }])).toBe(20);
    expect(averageCost([{ spend: 100, results: 0 }])).toBeNull();
  });
  it("reads the 4-week trend", () => {
    expect(trend([1, 1, 1, 1, 2, 2, 2, 2])).toBe(100);
    expect(trend([1, 2])).toBeNull();
  });
  it("scales cheap active campaigns, fixes costly big ones", () => {
    expect(verdict({ spend: 100, results: 20, weeks: w(3), active: true }, 10, 100)).toBe("scale");
    expect(verdict({ spend: 400, results: 20, weeks: w(3), active: true }, 10, 100)).toBe("fix");
    expect(verdict({ spend: 130, results: 10, weeks: w(3), active: true }, 10, 100)).toBe("watch");
    expect(verdict({ spend: 100, results: 10, weeks: w(3), active: true }, 10, 100)).toBe("keep");
  });
  it("calls little data learning, and a falling one watch", () => {
    expect(verdict({ spend: 10, results: 2, weeks: w(0), active: true }, 10, 100)).toBe("learning");
    expect(verdict({ spend: 90, results: 10, weeks: [4, 4, 4, 4, 2, 2, 2, 2], active: true }, 10, 100)).toBe("watch");
  });
});
