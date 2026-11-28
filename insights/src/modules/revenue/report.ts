import type { Platform, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { convert, fxTable } from "@/lib/fx";
import { matchProjects } from "@/modules/customers/profile";
import type { Model } from "./attribution";

/**
 * Revenue intelligence: ad spend joined to attributed outcomes — qualified
 * leads, meetings, reservations, sales and revenue — by platform, campaign,
 * ad set, ad, project, channel or month. Outcomes are counted in the period
 * they happened (not the period of the spend that preceded them).
 */

export const DIMS = ["platform", "campaign", "adset", "ad", "project", "channel", "month"] as const;
export type Dim = (typeof DIMS)[number];
export const DIM_NAME: Record<Dim, string> = { platform: "Platform", campaign: "Campaign", adset: "Ad set", ad: "Ad", project: "Project", channel: "Channel", month: "Month" };

export type RevenueScope = { clientId: string; accountIds: string[]; currency: string; reportingCurrency: string; /** All of the workspace's accounts: organic and unattributed outcomes are included. */ whole: boolean };
export type Range = { from: string; to: string };

export type RevRow = {
  key: string; label: string; spend: number | null; impressions: number; clicks: number; leads: number;
  qualified: number; meetings: number; attended: number; reservations: number; purchases: number; revenue: number;
};

export const blank = (key: string, label: string): RevRow => ({ key, label, spend: null, impressions: 0, clicks: 0, leads: 0, qualified: 0, meetings: 0, attended: 0, reservations: 0, purchases: 0, revenue: 0 });

/** Ratios. null where the base is zero or unknown. Pure. */
export function ratios(r: RevRow) {
  const per = (n: number) => (r.spend != null && n > 0 ? r.spend / n : null);
  return {
    cpl: per(r.leads), cpql: per(r.qualified), costPerMeeting: per(r.meetings), attendance: r.meetings ? r.attended / r.meetings : null,
    costPerReservation: per(r.reservations), cac: per(r.purchases), roas: r.spend ? r.revenue / r.spend : null,
    qualifiedRate: r.leads ? r.qualified / r.leads : null, closeRate: r.qualified ? r.purchases / r.qualified : null,
  };
}

const PL: Record<string, string> = { META: "Meta", GOOGLE: "Google", TIKTOK: "TikTok", LINKEDIN: "LinkedIn", SNAPCHAT: "Snapchat", DV360: "DV360", STACKADAPT: "StackAdapt" };

export async function revenueReport(s: RevenueScope, range: Range, model: Model, by: Dim) {
  const from = new Date(`${range.from}T00:00:00Z`), to = new Date(`${range.to}T23:59:59Z`);
  const fx = await fxTable();
  const accounts = await db.adAccount.findMany({ where: { id: { in: s.accountIds } }, select: { id: true, currency: true, platform: true } });
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const campaigns = await db.campaign.findMany({ where: { accountId: { in: s.accountIds } }, select: { id: true, name: true, platform: true } });
  const projects = await db.project.findMany({ where: { clientId: s.clientId }, select: { id: true, name: true, slug: true, aliases: true } });
  const rows = new Map<string, RevRow>();
  const row = (key: string, label: string) => rows.get(key) ?? (rows.set(key, blank(key, label)), rows.get(key)!);

  // ── spend, clicks and platform-reported leads ──
  const level = by === "adset" ? "ADSET" : by === "ad" ? "AD" : by === "campaign" || by === "project" ? "CAMPAIGN" : "ACCOUNT";
  if (by !== "channel" && s.accountIds.length) {
    const stats = await db.statDaily.groupBy({
      by: ["accountId", ...(level === "ACCOUNT" ? [] : ["entityId" as const]), ...(by === "month" ? ["date" as const] : [])] as Prisma.StatDailyScalarFieldEnum[],
      where: { accountId: { in: s.accountIds }, level, date: { gte: from, lte: to } },
      _sum: { spend: true, impressions: true, clicks: true, leads: true },
    }) as unknown as { accountId: string; entityId?: string; date?: Date; _sum: { spend: Prisma.Decimal | null; impressions: number | null; clicks: number | null; leads: number | null } }[];
    const names = by === "adset" || by === "ad" ? await entityNames(by, stats.map((x) => x.entityId!)) : new Map(campaigns.map((c) => [c.id, c.name]));
    const campProject = new Map(campaigns.map((c) => [c.id, matchProjects(c.name, projects)[0] ?? null]));
    for (const st of stats) {
      const a = acc.get(st.accountId);
      if (!a) continue;
      let key: string, label: string;
      if (by === "platform") { key = a.platform; label = PL[a.platform] ?? a.platform; }
      else if (by === "month") { key = st.date!.toISOString().slice(0, 7); label = key; }
      else if (by === "project") { const p = campProject.get(st.entityId!); key = p ?? "none"; label = p ? projects.find((x) => x.id === p)!.name : "No project in the campaign name"; }
      else { key = st.entityId!; label = names.get(key) ?? key; }
      const r = row(key, label);
      r.spend = (r.spend ?? 0) + convert(Number(st._sum.spend ?? 0), a.currency, s.currency, fx);
      r.impressions += st._sum.impressions ?? 0; r.clicks += st._sum.clicks ?? 0; r.leads += st._sum.leads ?? 0;
    }
  }

  // ── attributed outcomes ──
  const scoped = new Set(campaigns.map((c) => c.id));
  const recs = await db.attributionRecord.findMany({
    where: { clientId: s.clientId, model, occurredAt: { gte: from, lte: to }, ...(s.whole ? {} : { campaignId: { in: [...scoped] } }) },
    select: { outcome: true, credit: true, value: true, currency: true, platform: true, channel: true, campaignId: true, adSetId: true, adId: true, projectId: true, occurredAt: true },
  });
  const otherNames = by === "adset" || by === "ad" ? await entityNames(by, recs.map((r) => (by === "adset" ? r.adSetId : r.adId)).filter((x): x is string => !!x)) : new Map<string, string>();
  const campName = new Map(campaigns.map((c) => [c.id, c.name]));
  for (const rec of recs) {
    let key: string, label: string;
    const offAd = rec.channel === "Unattributed" ? "Unattributed" : `${rec.channel} (not an ad)`;
    if (by === "platform") { key = rec.platform ?? rec.channel; label = rec.platform ? PL[rec.platform] : rec.channel === "Unattributed" ? "Unattributed" : rec.channel; }
    else if (by === "campaign") { key = rec.campaignId ?? `~${rec.channel}`; label = rec.campaignId ? campName.get(rec.campaignId) ?? "Other campaign" : offAd; }
    else if (by === "adset") { key = rec.adSetId ?? `~${rec.channel}`; label = rec.adSetId ? otherNames.get(rec.adSetId) ?? "Ad set" : rec.campaignId ? "Website visit from a campaign (ad set unknown)" : offAd; }
    else if (by === "ad") { key = rec.adId ?? `~${rec.channel}`; label = rec.adId ? otherNames.get(rec.adId) ?? "Ad" : rec.campaignId ? "Website visit from a campaign (ad unknown)" : offAd; }
    else if (by === "project") { key = rec.projectId ?? "none"; label = rec.projectId ? projects.find((p) => p.id === rec.projectId)?.name ?? "Project" : "No project in the campaign name"; }
    else if (by === "channel") { key = rec.channel; label = rec.channel; }
    else { key = rec.occurredAt.toISOString().slice(0, 7); label = key; }
    const r = row(key, label);
    const c = rec.credit;
    if (rec.outcome === "qualified") r.qualified += c;
    else if (rec.outcome === "meeting_booked") r.meetings += c;
    else if (rec.outcome === "meeting_attended") r.attended += c;
    else if (rec.outcome === "reservation") r.reservations += c;
    else if (rec.outcome === "purchase") { r.purchases += c; r.revenue += convert(rec.value, rec.currency || s.reportingCurrency, s.currency, fx); }
  }

  const list = [...rows.values()].sort((a, b) => b.revenue - a.revenue || (b.spend ?? 0) - (a.spend ?? 0) || b.qualified - a.qualified);
  const total = list.reduce((t, r) => ({
    ...t, spend: (t.spend ?? 0) + (r.spend ?? 0), impressions: t.impressions + r.impressions, clicks: t.clicks + r.clicks, leads: t.leads + r.leads,
    qualified: t.qualified + r.qualified, meetings: t.meetings + r.meetings, attended: t.attended + r.attended, reservations: t.reservations + r.reservations, purchases: t.purchases + r.purchases, revenue: t.revenue + r.revenue,
  }), blank("total", "Total"));
  return { rows: list, total, outcomes: recs.length, platformOf: (k: string) => (PL[k] ? (k as Platform) : null) };
}

async function entityNames(by: "adset" | "ad", ids: string[]) {
  const u = [...new Set(ids)];
  const r = by === "adset" ? await db.adSet.findMany({ where: { id: { in: u } }, select: { id: true, name: true } }) : await db.ad.findMany({ where: { id: { in: u } }, select: { id: true, name: true } });
  return new Map(r.map((x) => [x.id, x.name]));
}

/** Purchases and revenue by platform under every model — how much the choice of model moves the credit. */
export async function modelComparison(s: RevenueScope, range: Range) {
  const from = new Date(`${range.from}T00:00:00Z`), to = new Date(`${range.to}T23:59:59Z`);
  const g = await db.attributionRecord.groupBy({ by: ["model", "platform", "channel"], where: { clientId: s.clientId, outcome: "purchase", occurredAt: { gte: from, lte: to } }, _sum: { credit: true } });
  const out = new Map<string, Record<string, number>>();
  for (const x of g) {
    const k = x.platform ? PL[x.platform] : x.channel;
    out.set(k, { ...(out.get(k) ?? {}), [x.model]: ((out.get(k) ?? {})[x.model] ?? 0) + (x._sum.credit ?? 0) });
  }
  return [...out.entries()].map(([label, m]) => ({ label, credit: m })).sort((a, b) => (b.credit.last ?? 0) - (a.credit.last ?? 0));
}
