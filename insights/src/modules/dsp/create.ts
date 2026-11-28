import type { AdConnection } from "@prisma/client";
import { db } from "@/lib/db";
import { connectorFor } from "@/platforms";
import { dvSend } from "@/platforms/dv360";
import { gDate, toMicros } from "@/platforms/dv360/normalize";
import { freshToken } from "@/worker/sync";

/**
 * A new DV360 campaign that can't spend until someone switches it on in DV360:
 * campaign paused, insertion order and line item in draft. Audience and
 * creatives come from Customers (synced list) and the creative library.
 */
export type DspCampaignSpec = {
  name: string; goal: "awareness" | "traffic" | "conversions"; budget: number; start: string; end: string; cpm: number;
  includeAudienceId?: string; excludeAudienceId?: string; creativeIds: string[];
};

const GOAL = { awareness: "CAMPAIGN_GOAL_TYPE_BRAND_AWARENESS", traffic: "CAMPAIGN_GOAL_TYPE_ONLINE_ACTION", conversions: "CAMPAIGN_GOAL_TYPE_ONLINE_ACTION" } as const;

/** What's wrong with a spec, in words (empty = fine). Pure. */
export function validateSpec(s: DspCampaignSpec, today = new Date().toISOString().slice(0, 10)): string[] {
  const p: string[] = [];
  if (!s.name.trim()) p.push("Name the campaign.");
  if (!(s.budget > 0)) p.push("Set a total budget.");
  if (!(s.cpm > 0)) p.push("Set a CPM bid.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.start) || !/^\d{4}-\d{2}-\d{2}$/.test(s.end)) p.push("Choose start and end dates.");
  else { if (s.start < today) p.push("The start date can't be in the past."); if (s.end <= s.start) p.push("The end date must be after the start."); }
  return p;
}

/** The three DV360 objects to create, in order. Pure (unit-tested). */
export function dv360Bodies(s: DspCampaignSpec) {
  return {
    campaign: {
      displayName: s.name, entityStatus: "ENTITY_STATUS_PAUSED",
      campaignGoal: { campaignGoalType: GOAL[s.goal], performanceGoal: { performanceGoalType: "PERFORMANCE_GOAL_TYPE_CPM", performanceGoalAmountMicros: toMicros(s.cpm) } },
      campaignFlight: { plannedDates: { startDate: gDate(s.start), endDate: gDate(s.end) } }, frequencyCap: { unlimited: true },
    },
    insertionOrder: (campaignId: string) => ({
      campaignId, displayName: `${s.name} · IO`, entityStatus: "ENTITY_STATUS_DRAFT",
      pacing: { pacingPeriod: "PACING_PERIOD_FLIGHT", pacingType: "PACING_TYPE_EVEN" }, frequencyCap: { unlimited: true },
      kpi: { kpiType: "KPI_TYPE_CPM", kpiAmountMicros: toMicros(s.cpm) },
      budget: { budgetUnit: "BUDGET_UNIT_CURRENCY", budgetSegments: [{ budgetAmountMicros: toMicros(s.budget), dateRange: { startDate: gDate(s.start), endDate: gDate(s.end) } }] },
    }),
    lineItem: (insertionOrderId: string) => ({
      insertionOrderId, displayName: `${s.name} · Display`, lineItemType: "LINE_ITEM_TYPE_DISPLAY_DEFAULT", entityStatus: "ENTITY_STATUS_DRAFT",
      flight: { flightDateType: "LINE_ITEM_FLIGHT_DATE_TYPE_INHERITED" }, budget: { budgetAllocationType: "LINE_ITEM_BUDGET_ALLOCATION_TYPE_UNLIMITED" },
      pacing: { pacingPeriod: "PACING_PERIOD_FLIGHT", pacingType: "PACING_TYPE_EVEN" }, frequencyCap: { unlimited: true },
      partnerRevenueModel: { markupType: "PARTNER_REVENUE_MODEL_MARKUP_TYPE_TOTAL_MEDIA_COST_MARKUP", markupAmount: "0" },
      bidStrategy: { fixedBid: { bidAmountMicros: toMicros(s.cpm) } }, creativeIds: s.creativeIds,
    }),
    audience: s.includeAudienceId || s.excludeAudienceId ? {
      audienceGroupDetails: {
        ...(s.includeAudienceId ? { includedFirstPartyAndPartnerAudienceGroups: [{ settings: [{ firstPartyAndPartnerAudienceId: s.includeAudienceId }] }] } : {}),
        ...(s.excludeAudienceId ? { excludedFirstPartyAndPartnerAudienceGroup: { settings: [{ firstPartyAndPartnerAudienceId: s.excludeAudienceId }] } } : {}),
      },
    } : null,
  };
}

export async function createDspCampaign(account: { id: string; platform: string; externalId: string; connection: AdConnection }, s: DspCampaignSpec): Promise<{ campaignExternalId: string; note: string }> {
  const problems = validateSpec(s);
  if (problems.length) throw new Error(problems.join(" "));
  if (account.platform !== "DV360") throw new Error("New campaigns can be created on DV360 from here; for StackAdapt use StackAdapt's campaign builder for now.");
  if (account.connection.isDemo) {
    // Demo: the campaign appears paused in the dashboard, nothing is sent anywhere.
    const c = await db.campaign.create({ data: { accountId: account.id, platform: "DV360", externalId: `demo-new-${Date.now()}`, name: s.name, objective: s.goal.toUpperCase(), status: "PAUSED", totalBudget: s.budget } });
    return { campaignExternalId: c.externalId, note: "Demo account: created here only." };
  }
  const token = await freshToken(account.connection, connectorFor("DV360", false));
  const a = account.externalId;
  const b = dv360Bodies(s);
  const camp: any = await dvSend(token, "POST", `advertisers/${a}/campaigns`, b.campaign);
  const io: any = await dvSend(token, "POST", `advertisers/${a}/insertionOrders`, b.insertionOrder(String(camp.campaignId)));
  const li: any = await dvSend(token, "POST", `advertisers/${a}/lineItems`, b.lineItem(String(io.insertionOrderId)));
  if (b.audience) await dvSend(token, "POST", `advertisers/${a}/lineItems/${li.lineItemId}/targetingTypes/TARGETING_TYPE_AUDIENCE_GROUP/assignedTargetingOptions`, b.audience);
  return { campaignExternalId: String(camp.campaignId), note: "Created in DV360: campaign paused, insertion order and line item in draft — review targeting there and switch them on." };
}
