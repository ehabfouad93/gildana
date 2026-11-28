import { db } from "@/lib/db";
import type { PersonHistory } from "./features";

/** Builds model histories from the database: timeline events, identified website actions and visits. Worker-safe. */
export async function loadHistories(clientId: string, only?: string[]): Promise<Map<string, PersonHistory & { stage: string }>> {
  const customers = await db.customer.findMany({
    where: { clientId, mergedIntoId: null, ...(only ? { id: { in: only } } : {}) },
    select: { id: true, stage: true, firstSeenAt: true, phoneEnc: true, emailEnc: true, budget: true, projectIds: true },
  });
  const projects = new Map((await db.project.findMany({ where: { clientId }, select: { id: true, priceFrom: true, priceTo: true } })).map((p) => [p.id, p]));
  const out = new Map<string, PersonHistory & { stage: string }>();
  for (const c of customers) {
    const prices = c.projectIds.map((p) => projects.get(p)?.priceFrom ?? projects.get(p)?.priceTo ?? null).filter((x): x is number => !!x);
    out.set(c.id, {
      stage: c.stage, events: [], visits: [], firstSeenAt: c.firstSeenAt, leadPlatform: null, hasPhone: !!c.phoneEnc, hasEmail: !!c.emailEnc,
      budgetRatio: c.budget && prices.length ? c.budget / Math.min(...prices) : null,
    });
  }
  const ids = [...out.keys()];
  for (let i = 0; i < ids.length; i += 5000) {
    const part = ids.slice(i, i + 5000);
    const evs = await db.customerEvent.findMany({ where: { customerId: { in: part } }, select: { customerId: true, type: true, occurredAt: true, props: true }, orderBy: { occurredAt: "asc" } });
    for (const e of evs) {
      const h = out.get(e.customerId)!;
      h.events.push({ type: e.type, at: e.occurredAt });
      if (e.type === "lead" && !h.leadPlatform) h.leadPlatform = String((e.props as Record<string, unknown>)?.platform ?? "") || null;
    }
    const web = await db.$queryRaw<{ cid: string; type: string; at: Date }[]>`
      SELECT ci."customerId" AS cid, CASE WHEN te.type = 'form_submit' THEN 'form_submit' ELSE te.name END AS type, te.ts AS at
      FROM "CustomerIdentifier" ci
      JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
      JOIN "TrackEvent" te ON te."sessionId" = ts.id
      WHERE ci."customerId" = ANY(${part}) AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL
        AND (te.type = 'form_submit' OR (te.type IN ('custom', 'conversion') AND te.name IN ('payment_plan_view', 'price_view', 'unit_view', 'project_view', 'brochure_download', 'video_play', 'video_complete', 'whatsapp_click', 'call_click', 'meeting_booking')))`;
    for (const w of web) out.get(w.cid)?.events.push({ type: w.type, at: w.at });
    const visits = await db.$queryRaw<{ cid: string; at: Date }[]>`
      SELECT ci."customerId" AS cid, ts."startedAt" AS at FROM "CustomerIdentifier" ci
      JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
      WHERE ci."customerId" = ANY(${part}) AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL`;
    for (const v of visits) out.get(v.cid)?.visits.push(v.at);
  }
  return out;
}
