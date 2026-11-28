import { describe as group, expect, it } from "vitest";
import { describe, matches, parseRule, referencedAudiences, type Facts } from "@/modules/audiences/rules";
import { TEMPLATES, templateByKey } from "@/modules/audiences/templates";

const now = new Date("2026-11-28T12:00:00Z");
const ago = (d: number) => new Date(now.getTime() - d * 86_400_000);
const base: Facts = {
  stage: "lead", projectIds: ["ps"], scores: { intent: 70, value: 30, identity: 90, probability: 0.4 }, city: "Cairo", budget: 5e6,
  hasPhone: true, hasEmail: false, sources: ["meta lead", "website"], firstSeenAt: ago(20), lastSeenAt: ago(1), consent: { ads: "granted" },
  events: [{ type: "payment_plan_view", at: ago(2), projectId: "ps" }, { type: "lead", at: ago(20) }], visits: [ago(1), ago(3)], audiences: [],
};

group("the brief's example: Porto Sokhna high intent", () => {
  const rule = templateByKey("high_intent_project")!.rule("ps");
  it("matches a lead who viewed the payment plan, came twice this week, intent 60+, no reservation", () => {
    expect(matches(rule, base, now)).toBe(true);
  });
  it("drops out after a reservation", () => {
    expect(matches(rule, { ...base, events: [...base.events, { type: "reservation", at: ago(0) }] }, now)).toBe(false);
  });
  it("needs two visits within 7 days", () => {
    expect(matches(rule, { ...base, visits: [ago(1), ago(9)] }, now)).toBe(false);
  });
  it("needs the right project and intent", () => {
    expect(matches(rule, { ...base, projectIds: ["pg"] }, now)).toBe(false);
    expect(matches(rule, { ...base, scores: { ...base.scores, intent: 59 } }, now)).toBe(false);
  });
  it("reads as a sentence", () => {
    expect(describe(rule, { projects: { ps: "Porto Sokhna" }, audiences: {} })).toBe(
      "Interested in Porto Sokhna AND Viewed the payment plan in the last 30 days AND Website visits at least 2 in 7 days AND Intent score at least 60 AND Never: Reservation",
    );
  });
});

group("conditions", () => {
  it("OR groups, counts and windows", () => {
    const r = parseRule({ op: "or", items: [{ kind: "event", type: "price_view", days: 14 }, { kind: "event", type: "payment_plan_view", count: 2, op: ">=" }] });
    expect(matches(r, base, now)).toBe(false); // one payment plan view, no price view
    expect(matches(r, { ...base, events: [...base.events, { type: "payment_plan_view", at: ago(40) }] }, now)).toBe(true);
  });
  it("date ranges", () => {
    const r = parseRule({ op: "and", items: [{ kind: "event", type: "lead", from: "2026-11-01", to: "2026-11-10" }] });
    expect(matches(r, base, now)).toBe(true);
    expect(matches(r, { ...base, events: [{ type: "lead", at: ago(2) }] }, now)).toBe(false);
  });
  it("probability is stored 0–1 and compared in percent", () => {
    expect(matches(parseRule({ op: "and", items: [{ kind: "score", score: "probability", op: ">=", value: 40 }] }), base, now)).toBe(true);
    expect(matches(parseRule({ op: "and", items: [{ kind: "score", score: "probability", op: ">=", value: 40 }] }), { ...base, scores: { ...base.scores, probability: null } }, now)).toBe(false);
  });
  it("consent, contact, source, other audiences", () => {
    const r = parseRule({ op: "and", items: [{ kind: "consent", purpose: "ads", status: "granted" }, { kind: "contact", has: "phone" }, { kind: "source", value: "meta" }, { kind: "audience", audienceId: "sup", not: true }] });
    expect(matches(r, base, now)).toBe(true);
    expect(matches(r, { ...base, audiences: ["sup"] }, now)).toBe(false);
    expect(referencedAudiences(r)).toEqual(["sup"]);
  });
  it("rejects bad rules", () => {
    expect(() => parseRule({ op: "and", items: [] })).toThrow();
    expect(() => parseRule({ op: "and", items: [{ kind: "score", score: "intent", op: ">=", value: 200 }] })).toThrow();
    const deep = { op: "and", items: [{ op: "and", items: [{ op: "and", items: [{ op: "and", items: [{ op: "and", items: [{ kind: "contact", has: "any" }] }] }] }] }] };
    expect(() => parseRule(deep)).toThrow(/4 groups/);
  });
  it("every template builds a valid rule", () => {
    for (const t of TEMPLATES) expect(() => parseRule(t.rule("p1"))).not.toThrow();
  });
});

group("negated groups", () => {
  it("NOT (…) inverts a whole group and reads as such", () => {
    const r = parseRule({ op: "and", items: [{ kind: "contact", has: "any" }, { op: "or", not: true, items: [{ kind: "stage", in: ["purchase"] }, { kind: "stage", in: ["meeting_booked"] }] }] });
    expect(matches(r, base, now)).toBe(true);
    expect(matches(r, { ...base, stage: "purchase" }, now)).toBe(false);
    expect(describe(r, { projects: {}, audiences: {} })).toBe("Has a phone or email AND NOT (Stage is Purchase OR Stage is Meeting booked)");
  });
});

group("journey steps", async () => {
  const { JOURNEY_TEMPLATES, stepAudienceRule } = await import("@/modules/journeys/journeys");
  it("each person sits in the furthest step they qualify for, and leaves at the exit", () => {
    const t = JOURNEY_TEMPLATES.find((x) => x.key === "project_funnel")!;
    const steps = t.steps("ps"), exit = t.exit("ps");
    const f = { ...base, events: [{ type: "project_view", at: ago(2) }, { type: "price_view", at: ago(1) }], scores: { ...base.scores, intent: 30 } };
    const at = steps.map((_, i) => matches(stepAudienceRule(steps, i, exit), f, now));
    expect(at).toEqual([false, false, false, true, false]); // pricing, not features (a later step wins)
    expect(steps.map((_, i) => matches(stepAudienceRule(steps, i, exit), { ...f, stage: "meeting_booked" }, now)).every((x) => !x)).toBe(true);
  });
});
