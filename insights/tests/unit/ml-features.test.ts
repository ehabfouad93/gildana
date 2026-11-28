import { describe, expect, it } from "vitest";
import { examples, featureVector, FEATURES, scoresFor, stageAt, TARGETS, type PersonHistory } from "@/modules/ml/features";

const now = new Date("2026-11-28T00:00:00Z");
const d = (days: number) => new Date(now.getTime() - days * 86_400_000);
const at = (k: string) => FEATURES.findIndex((f) => f.key === k);
const person = (events: { type: string; at: Date }[]): PersonHistory => ({ events, visits: [d(101), d(99)], firstSeenAt: d(110), leadPlatform: "META", hasPhone: true, hasEmail: false, budgetRatio: null });

describe("model features", () => {
  it("count only what happened before the snapshot", () => {
    const h = person([{ type: "payment_plan_view", at: d(101) }, { type: "payment_plan_view", at: d(99) }]);
    const x = featureVector(h, d(100));
    expect(x[at("payment_plan_7d")]).toBe(1);
    expect(x[at("visits_30d")]).toBe(1);
    expect(x[at("lead_meta")]).toBe(1);
    expect(x[at("budget_ratio")]).toBe(-1);
  });
  it("WhatsApp first reply time", () => {
    const h = person([{ type: "whatsapp_in", at: new Date(+d(50)) }, { type: "whatsapp_out", at: new Date(+d(50) + 30 * 60_000) }]);
    expect(featureVector(h, d(10))[at("wa_first_reply_min")]).toBeCloseTo(30);
    expect(featureVector(h, new Date(+d(50) + 60_000))[at("wa_first_reply_min")]).toBe(-1); // reply not yet sent
  });
  it("stage at a moment", () => {
    const ev = [{ type: "lead", at: d(90) }, { type: "qualified", at: d(80) }];
    expect(stageAt(ev, d(85))).toBe(0);
    expect(stageAt(ev, d(70))).toBe(1);
  });
});

describe("training examples", () => {
  const q = TARGETS.find((t) => t.key === "qualified")!;
  it("label = reached the target within the horizon after the snapshot", () => {
    const yes = examples(person([{ type: "lead", at: d(100) }, { type: "qualified", at: d(95) }]), q, now);
    expect(yes.map((e) => e.y)).toEqual([1]); // later snapshots would be after qualifying
    const no = examples(person([{ type: "lead", at: d(100) }]), q, now);
    expect(no.map((e) => e.y)).toEqual([0, 0, 0, 0]);
  });
  it("no example while the outcome can't be known yet", () => {
    expect(examples(person([{ type: "lead", at: d(10) }]), q, now)).toEqual([]);
  });
  it("snapshot features never include the outcome", () => {
    const ex = examples(person([{ type: "lead", at: d(100) }, { type: "qualified", at: d(95) }]), q, now)[0];
    expect(ex.x[at("stage_rank")]).toBe(0);
  });
  it("who is scored for what", () => {
    expect(scoresFor("lead").map((t) => t.key)).toEqual(["qualified", "purchase"]);
    expect(scoresFor("purchase")).toEqual([]);
  });
});

describe("when a model is put in use", async () => {
  const { decide } = await import("@/modules/ml/train");
  const ok = { positives: 200, auc: 0.72, baselineAuc: 0.6, validationPositives: 40, validationNegatives: 400 };
  it("better than the current estimate, checked on enough unseen data", () => expect(decide(ok).use).toBe(true));
  it("not when the unseen period has too few outcomes to judge it", () => expect(decide({ ...ok, validationPositives: 1 })).toMatchObject({ use: false, why: expect.stringMatching(/Can't be checked/) }));
  it("not with too little history", () => expect(decide({ ...ok, positives: 30 }).use).toBe(false));
  it("not when it barely beats the stage estimate", () => expect(decide({ ...ok, auc: 0.605, baselineAuc: 0.6 }).use).toBe(false));
  it("not when ranking is weak", () => expect(decide({ ...ok, auc: 0.55, baselineAuc: 0.5 }).use).toBe(false));
});
