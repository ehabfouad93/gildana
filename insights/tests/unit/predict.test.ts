import { describe, expect, it } from "vitest";
import { MIN_PEOPLE, predict, stageTimes, train, wilsonLow } from "@/modules/predict/model";

const now = new Date("2026-11-28T00:00:00Z");
const d = (days: number) => new Date(now.getTime() - days * 86_400_000);

/** n leads 90 days ago; k of them qualified `after` days later; `signal` adds two payment-plan views just before the lead. */
function people(n: number, k: number, opts: { signal?: boolean; after?: number } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    events: [
      { type: "lead", at: d(90) },
      ...(opts.signal ? [{ type: "payment_plan_view", at: d(92) }, { type: "payment_plan_view", at: d(91) }] : []),
      ...(i < k ? [{ type: "qualified", at: d(90 - (opts.after ?? 5)) }] : []),
    ],
  }));
}

describe("next-step prediction", () => {
  it("first time each stage was reached", () => {
    expect(stageTimes({ events: [{ type: "crm_lead", at: d(10) }, { type: "lead", at: d(20) }, { type: "meeting_booked", at: d(5) }] })).toEqual({ lead: d(20), meeting_booked: d(5) });
  });

  it("learns transition rates with counts and medians", () => {
    const cells = train([...people(60, 15), ...people(40, 24, { signal: true })], now);
    const any = cells.find((c) => c.stage === "lead" && c.signal === "any")!;
    expect(any).toMatchObject({ n: 100, k: 39, medianDays: 5 });
    const sig = cells.find((c) => c.stage === "lead" && c.signal === "payment_plan_2x")!;
    expect(sig).toMatchObject({ n: 40, k: 24 });
  });

  it("ignores entries whose outcome isn't known yet (younger than the horizon)", () => {
    const fresh = [{ events: [{ type: "lead", at: d(3) }] }];
    expect(train(fresh, now)).toEqual([]);
  });

  it("predicts from the most specific well-supported signal, with its evidence", () => {
    const cells = train([...people(60, 15), ...people(40, 24, { signal: true })], now);
    const p = predict(cells, "lead", { payment_plan_view: 2 });
    expect(p.probability).toBeCloseTo(0.6);
    expect("evidence" in p && p.evidence).toBe("60% of 40 leads who viewed the payment plan twice or more were qualified within 30 days (typically after 5 days).");
    expect(predict(cells, "lead", {}).probability).toBeCloseTo(0.39);
  });

  it("says so when there isn't enough history", () => {
    const p = predict(train(people(MIN_PEOPLE - 1, 10), now), "lead", {});
    expect(p.probability).toBeNull();
    expect("reason" in p && p.reason).toMatch(/Not enough history/);
  });

  it("Wilson lower bound is conservative for small samples", () => {
    expect(wilsonLow(5, 10)).toBeLessThan(wilsonLow(50, 100));
    expect(wilsonLow(0, 0)).toBe(0);
  });
});
