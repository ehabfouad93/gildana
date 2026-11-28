import { describe, expect, it } from "vitest";
import { attribute, campaignOf, credits, inHoldout, inWindow, lift, platformOf, type Touch } from "@/modules/revenue/attribution";

const d = (s: string) => new Date(`${s}T12:00:00Z`);
const touch = (key: string, at: string, extra: Partial<Touch> = {}): Touch => ({ key, kind: "website visit", at: d(at), platform: null, channel: "Organic search", campaignId: null, adSetId: null, adId: null, ...extra });
const sum = (xs: { credit: number }[]) => xs.reduce((a, x) => a + x.credit, 0);

describe("attribution models", () => {
  const ts = [touch("a", "2026-10-01"), touch("b", "2026-10-05"), touch("c", "2026-10-09"), touch("d", "2026-10-12")];
  it("first and last give everything to one touch", () => {
    expect(credits("first", ts)).toEqual([{ touch: ts[0], credit: 1 }]);
    expect(credits("last", ts)).toEqual([{ touch: ts[3], credit: 1 }]);
  });
  it("linear splits evenly; position gives 40/20/40", () => {
    expect(credits("linear", ts).map((c) => c.credit)).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(credits("position", ts).map((c) => c.credit)).toEqual([0.4, 0.1, 0.1, 0.4]);
    expect(credits("position", ts.slice(0, 2)).map((c) => c.credit)).toEqual([0.5, 0.5]);
  });
  it("every model hands out exactly one outcome", () => {
    for (const m of ["first", "last", "linear", "position"] as const) for (const n of [1, 2, 3, 5]) expect(sum(credits(m, ts.concat(ts).slice(0, n)))).toBeCloseTo(1);
  });
  it("no touch → one unattributed credit", () => {
    expect(credits("linear", [])).toEqual([{ touch: null, credit: 1 }]);
  });
  it("only touches inside the window and before the outcome count", () => {
    expect(inWindow(ts, d("2026-10-10"), 7).map((t) => t.key)).toEqual(["b", "c"]);
  });
  it("rows per outcome and model, with credited value", () => {
    const rows = attribute([{ id: "o1", type: "purchase", at: d("2026-10-20"), value: 1000, currency: "EGP", projectId: "p" }], ts.slice(2), 90);
    expect(rows.filter((r) => r.model === "linear").map((r) => [r.touchKey, r.value])).toEqual([["c", 500], ["d", 500]]);
    expect(rows.filter((r) => r.model === "last")).toHaveLength(1);
    const none = attribute([{ id: "o2", type: "qualified", at: d("2026-10-20"), value: 0, currency: "", projectId: null }], [], 90);
    expect(none.map((r) => r.channel)).toEqual(["Unattributed", "Unattributed", "Unattributed", "Unattributed"]);
  });
});

describe("where a visit came from", () => {
  it("click ids first, then utm source on paid traffic", () => {
    expect(platformOf({ clickIdType: "gclid", utmSource: "", refHost: "", channel: "Paid search" })).toBe("GOOGLE");
    expect(platformOf({ clickIdType: "", utmSource: "instagram", refHost: "", channel: "Paid social" })).toBe("META");
    expect(platformOf({ clickIdType: "", utmSource: "facebook", refHost: "", channel: "Organic social" })).toBeNull();
  });
  it("utm_campaign matches a campaign id or exact name on that platform", () => {
    const cs = [{ id: "c1", name: "Porto Sokhna | Leads", externalId: "120000111", platform: "META" as const }, { id: "c2", name: "Porto Sokhna | Leads", externalId: "999", platform: "GOOGLE" as const }];
    expect(campaignOf("120000111", null, cs)).toBe("c1");
    expect(campaignOf("porto sokhna | leads", "GOOGLE", cs)).toBe("c2");
    expect(campaignOf("other", "META", cs)).toBeNull();
  });
});

describe("holdout experiments", () => {
  it("assignment is stable and close to the share asked for", () => {
    expect(inHoldout("cust1", "exp1", 10)).toBe(inHoldout("cust1", "exp1", 10));
    const n = Array.from({ length: 20_000 }, (_, i) => inHoldout(`c${i}`, "exp1", 10)).filter(Boolean).length;
    expect(n / 20_000).toBeGreaterThan(0.09);
    expect(n / 20_000).toBeLessThan(0.11);
  });
  it("lift with interval and p-value; small samples are flagged", () => {
    const l = lift(2000, 160, 400, 20); // 8% vs 5%
    expect(l.diff).toBeCloseTo(0.03);
    expect(l.relative).toBeCloseTo(0.6);
    expect(l.incremental).toBeCloseTo(60);
    expect(l.significant).toBe(true);
    expect(l.low).toBeGreaterThan(0);
    const small = lift(40, 4, 5, 0);
    expect(small.enough).toBe(false);
    expect(small.significant).toBe(false);
    expect(lift(1000, 50, 1000, 50).pValue).toBeCloseTo(1);
  });
});

describe("programmatic touches", () => {
  it("DV360 and StackAdapt click ids and sources", () => {
    expect(platformOf({ clickIdType: "dclid", utmSource: "", refHost: "", channel: "Display" })).toBe("DV360");
    expect(platformOf({ clickIdType: "sapid", utmSource: "", refHost: "", channel: "Display" })).toBe("STACKADAPT");
    expect(platformOf({ clickIdType: "", utmSource: "stackadapt", refHost: "", channel: "Display" })).toBe("STACKADAPT");
  });
});
