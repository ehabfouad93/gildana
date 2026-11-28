import type { Platform } from "@prisma/client";
import { db } from "@/lib/db";
import { attribute, campaignOf, platformOf, OUTCOMES, type Outcome, type Row, type Touch } from "./attribution";

/**
 * Rebuilds a workspace's attribution rows from the customer timelines.
 * Worker-safe; also run on demand from the Revenue page.
 */

export const WINDOW_DAYS = 90;
const PLATFORMS = new Set(["META", "GOOGLE", "LINKEDIN", "SNAPCHAT", "TIKTOK"]);

export async function rebuildAttribution(clientId: string, sinceDays = 730): Promise<{ outcomes: number; rows: number }> {
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const campaigns = await db.campaign.findMany({ where: { account: { connection: { clientId } } }, select: { id: true, name: true, externalId: true, platform: true } });

  const outcomeEvents = await db.customerEvent.findMany({
    where: { clientId, type: { in: [...OUTCOMES] }, occurredAt: { gte: since }, customer: { mergedIntoId: null } },
    select: { id: true, customerId: true, type: true, occurredAt: true, props: true, projectId: true },
  });
  const people = [...new Set(outcomeEvents.map((e) => e.customerId))];
  const touches = new Map<string, Touch[]>();
  const add = (cid: string, t: Touch) => touches.set(cid, [...(touches.get(cid) ?? []), t]);

  for (let i = 0; i < people.length; i += 5000) {
    const ids = people.slice(i, i + 5000);
    const leads = await db.customerEvent.findMany({ where: { customerId: { in: ids }, type: "lead" }, select: { id: true, customerId: true, occurredAt: true, props: true } });
    for (const l of leads) {
      const p = (l.props as Record<string, unknown>) ?? {};
      const platform = PLATFORMS.has(String(p.platform)) ? (p.platform as Platform) : null;
      add(l.customerId, { key: `lead:${l.id}`, kind: "ad lead", at: l.occurredAt, platform, channel: platform ? "Paid social" : "Ad lead", campaignId: (p.campaignId as string) ?? null, adSetId: (p.adSetId as string) ?? null, adId: (p.adId as string) ?? null });
    }
    const visits = await db.$queryRaw<{ cid: string; sid: string; at: Date; channel: string; utmSource: string; utmCampaign: string; clickIdType: string; refHost: string }[]>`
      SELECT ci."customerId" AS cid, ts.id AS sid, ts."startedAt" AS at, ts.channel, ts."utmSource", ts."utmCampaign", ts."clickIdType", ts."refHost"
      FROM "CustomerIdentifier" ci
      JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
      WHERE ci."customerId" = ANY(${ids}) AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL AND ts.channel <> 'Direct'`;
    for (const v of visits) {
      const platform = platformOf(v);
      add(v.cid, { key: `visit:${v.sid}`, kind: "website visit", at: v.at, platform, channel: v.channel, campaignId: campaignOf(v.utmCampaign, platform, campaigns), adSetId: null, adId: null });
    }
  }

  const rows: (Row & { clientId: string; customerId: string })[] = [];
  const byPerson = new Map<string, Outcome[]>();
  for (const e of outcomeEvents) {
    const p = (e.props as Record<string, unknown>) ?? {};
    byPerson.set(e.customerId, [...(byPerson.get(e.customerId) ?? []), { id: e.id, type: e.type, at: e.occurredAt, value: Number(p.value) || 0, currency: typeof p.currency === "string" ? p.currency : "", projectId: e.projectId }]);
  }
  for (const [cid, os] of byPerson) for (const r of attribute(os, touches.get(cid) ?? [], WINDOW_DAYS)) rows.push({ ...r, clientId, customerId: cid });

  await db.$transaction(async (tx) => {
    await tx.attributionRecord.deleteMany({ where: { clientId } });
    for (let i = 0; i < rows.length; i += 5000) await tx.attributionRecord.createMany({ data: rows.slice(i, i + 5000) });
  }, { timeout: 120_000 });
  return { outcomes: outcomeEvents.length, rows: rows.length };
}
