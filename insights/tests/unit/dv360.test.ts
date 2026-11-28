import { describe, expect, it } from "vitest";
import { dateOf, gDate, micros, parseReport, rollup, statusOf, toMicros } from "@/platforms/dv360/normalize";

const CSV = `Date,Campaign ID,Line Item ID,Creative ID,Impressions,Clicks,Total Conversions,Total Media Cost (Advertiser Currency),Complete Views (Video)
2026/11/26,111,L1,C1,"1,000",10,1,12.50,0
2026/11/26,111,L1,C2,500,4,0,6.25,30
2026/11/27,111,L2,C1,200,1,0,2.00,0

Report Time:,2026/11/28 10:00
Date Range:,2026/11/26 to 2026/11/27`;

describe("DV360 report", () => {
  const rows = parseReport(CSV);
  it("reads rows by column name and stops at the summary", () => {
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ date: "2026-11-26", campaignId: "111", lineItemId: "L1", creativeId: "C1", impressions: 1000, clicks: 10, conversions: 1, spend: 12.5, videoViews: 0 });
  });
  it("rolls up to line item, campaign and account", () => {
    const s = rollup(rows, "ADV");
    expect(s.find((x) => x.level === "ADSET" && x.externalId === "L1" && x.date === "2026-11-26")).toMatchObject({ spend: 18.75, impressions: 1500, videoViews: 30 });
    expect(s.find((x) => x.level === "CAMPAIGN" && x.date === "2026-11-27")).toMatchObject({ spend: 2, clicks: 1 });
    expect(s.filter((x) => x.level === "ACCOUNT").reduce((a, x) => a + (x.spend ?? 0), 0)).toBeCloseTo(20.75);
    expect(s.find((x) => x.level === "AD")!.externalId).toBe("L1:C1");
  });
  it("rejects a report with other columns", () => {
    expect(() => parseReport("Foo,Bar\n1,2")).toThrow(/Unexpected/);
  });
});

describe("DV360 values", () => {
  it("statuses, micros, dates", () => {
    expect(statusOf("ENTITY_STATUS_ACTIVE")).toBe("ACTIVE");
    expect(statusOf("ENTITY_STATUS_PAUSED")).toBe("PAUSED");
    expect(micros("2500000")).toBe(2.5);
    expect(toMicros(2.5)).toBe("2500000");
    expect(dateOf({ year: 2026, month: 3, day: 7 })).toBe("2026-03-07");
    expect(gDate("2026-03-07")).toEqual({ year: 2026, month: 3, day: 7 });
  });
});

describe("new DV360 campaign", async () => {
  const { dv360Bodies, validateSpec } = await import("@/modules/dsp/create");
  const spec = { name: "Porto Sokhna awareness", goal: "awareness" as const, budget: 5000, start: "2026-12-01", end: "2026-12-31", cpm: 2.5, includeAudienceId: "123", creativeIds: ["c1"] };
  it("validates in words", () => {
    expect(validateSpec(spec, "2026-11-28")).toEqual([]);
    expect(validateSpec({ ...spec, end: "2026-11-30", budget: 0 }, "2026-11-28")).toEqual(["Set a total budget.", "The end date must be after the start."]);
  });
  it("never creates anything that can spend", () => {
    const b = dv360Bodies(spec);
    expect(b.campaign.entityStatus).toBe("ENTITY_STATUS_PAUSED");
    expect(b.insertionOrder("1").entityStatus).toBe("ENTITY_STATUS_DRAFT");
    expect(b.lineItem("2").entityStatus).toBe("ENTITY_STATUS_DRAFT");
    expect(b.insertionOrder("1").budget.budgetSegments[0].budgetAmountMicros).toBe("5000000000");
    expect(b.audience?.audienceGroupDetails).toHaveProperty("includedFirstPartyAndPartnerAudienceGroups");
  });
});
