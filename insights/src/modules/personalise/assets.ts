import { db } from "@/lib/db";
import { stageOf } from "@/lib/funnel";
import { matchProjects } from "@/modules/customers/profile";
import { guessStage, languageOf, type MessageStage } from "./rules";

/** Creative library: imported from the ads already running, tagged, approved before use. Worker-safe. */

export async function importFromAds(clientId: string): Promise<{ added: number; total: number }> {
  const projects = await db.project.findMany({ where: { clientId }, select: { id: true, name: true, slug: true, aliases: true } });
  const ads = await db.ad.findMany({
    where: { account: { connection: { clientId } }, creativeExternalId: { not: "" } },
    orderBy: { updatedAt: "desc" }, take: 3000,
    select: { id: true, name: true, headline: true, body: true, cta: true, format: true, thumbUrl: true, platform: true, accountId: true, creativeExternalId: true, account: { select: { companyId: true } },
      campaign: { select: { name: true } }, adSet: { select: { name: true, funnelStage: true, funnelStageManual: true } } },
  });
  const seen = new Set((await db.contentAsset.findMany({ where: { clientId }, select: { creativeExternalId: true } })).map((a) => a.creativeExternalId));
  const fresh = new Map<string, (typeof ads)[number]>();
  for (const a of ads) if (!seen.has(a.creativeExternalId) && !fresh.has(a.creativeExternalId)) fresh.set(a.creativeExternalId, a);
  const data = [...fresh.values()].map((a) => ({
    clientId, companyId: a.account.companyId, platform: a.platform, accountId: a.accountId, adId: a.id, creativeExternalId: a.creativeExternalId,
    projectId: matchProjects(`${a.campaign.name} ${a.adSet.name} ${a.name} ${a.headline}`, projects)[0] ?? null,
    stage: guessStage({ headline: a.headline, body: a.body, name: a.name, format: a.format, adSetStage: stageOf(a.adSet) }),
    language: languageOf(`${a.headline} ${a.body}`), format: a.format || "image", name: a.name.slice(0, 200), headline: a.headline.slice(0, 300), body: a.body.slice(0, 2000), cta: a.cta, thumbnail: a.thumbUrl,
  }));
  for (let i = 0; i < data.length; i += 1000) await db.contentAsset.createMany({ data: data.slice(i, i + 1000), skipDuplicates: true });
  return { added: data.length, total: seen.size + data.length };
}

/** Spend, leads and CRM outcomes of every ad that used each creative (last 90 days, last-touch credit). */
export async function assetPerformance(clientId: string, creativeIds: string[]) {
  if (!creativeIds.length) return new Map<string, { spend: number; leads: number; qualified: number; meetings: number; sales: number }>();
  const ads = await db.ad.findMany({ where: { account: { connection: { clientId } }, creativeExternalId: { in: creativeIds } }, select: { id: true, creativeExternalId: true } });
  const since = new Date(Date.now() - 90 * 86_400_000);
  const [stats, outs] = await Promise.all([
    db.statDaily.groupBy({ by: ["entityId"], where: { level: "AD", entityId: { in: ads.map((a) => a.id) }, date: { gte: since } }, _sum: { spend: true, leads: true } }),
    db.attributionRecord.groupBy({ by: ["adId", "outcome"], where: { clientId, model: "last", adId: { in: ads.map((a) => a.id) }, occurredAt: { gte: since } }, _sum: { credit: true } }),
  ]);
  const byAd = new Map(ads.map((a) => [a.id, a.creativeExternalId]));
  const out = new Map<string, { spend: number; leads: number; qualified: number; meetings: number; sales: number }>();
  const row = (c: string) => out.get(c) ?? (out.set(c, { spend: 0, leads: 0, qualified: 0, meetings: 0, sales: 0 }), out.get(c)!);
  // Spend is in each account's currency; the library shows it per creative, so one account (one currency) per row.
  for (const s of stats) { const r = row(byAd.get(s.entityId)!); r.spend += Number(s._sum.spend ?? 0); r.leads += s._sum.leads ?? 0; }
  for (const o of outs) {
    const r = row(byAd.get(o.adId!)!);
    const n = o._sum.credit ?? 0;
    if (o.outcome === "qualified") r.qualified += n; else if (o.outcome === "meeting_booked") r.meetings += n; else if (o.outcome === "purchase") r.sales += n;
  }
  return out;
}

/** Approved creatives for a message stage (and project, preferring exact matches), best first. */
export async function approvedFor(clientId: string, stage: MessageStage, projectId?: string | null, accountId?: string | null, limit = 3) {
  const list = await db.contentAsset.findMany({ where: { clientId, stage, status: "approved", ...(accountId ? { accountId } : {}) }, orderBy: { reviewedAt: "desc" }, take: 30 });
  return list.sort((a, b) => Number(b.projectId === projectId) - Number(a.projectId === projectId)).slice(0, limit);
}
