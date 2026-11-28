import { db } from "@/lib/db";
import type { Group } from "@/modules/audiences/rules";
import { nextBestAction, type ActionKey, type MessageStage, type Nba, type Person } from "./rules";

/** Next best action for every live customer of a workspace, from a handful of grouped queries. Worker-safe. */

const DAY = 86_400_000;

export async function planWorkspace(clientId: string, companyIds: string[] | null = null) {
  const since = new Date(Date.now() - 14 * DAY);
  const customers = await db.customer.findMany({
    where: { clientId, mergedIntoId: null, ...(companyIds ? { companyId: { in: companyIds } } : {}) },
    select: { id: true, name: true, stage: true, intentScore: true, valueScore: true, purchaseProb: true, projectIds: true },
  });
  const ids = customers.map((c) => c.id);
  const map = <T,>(rows: { cid: string; v: T }[]) => new Map(rows.map((r) => [r.cid, r.v]));
  const [consent, leadish, scores, counts, lastWa, lastContact] = await Promise.all([
    db.$queryRaw<{ cid: string; v: string }[]>`SELECT DISTINCT ON ("customerId") "customerId" AS cid, status AS v FROM "ConsentRecord" WHERE "customerId" = ANY(${ids}) AND purpose = 'ads' ORDER BY "customerId", at DESC`,
    db.$queryRaw<{ cid: string }[]>`SELECT DISTINCT "customerId" AS cid FROM "CustomerIdentifier" WHERE "customerId" = ANY(${ids}) AND source <> 'website'`,
    db.customerScore.findMany({ where: { customerId: { in: ids } }, select: { customerId: true, target: true, probability: true } }),
    db.$queryRaw<{ cid: string; type: string; n: bigint }[]>`
      SELECT "customerId" AS cid, type, count(*) AS n FROM "CustomerEvent"
      WHERE "customerId" = ANY(${ids}) AND "occurredAt" >= ${since} AND type IN ('whatsapp_pricing', 'whatsapp_meeting_request', 'meeting_no_show', 'meeting_booking')
      GROUP BY 1, 2
      UNION ALL
      SELECT ci."customerId" AS cid, te.name AS type, count(*) AS n FROM "CustomerIdentifier" ci
      JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
      JOIN "TrackEvent" te ON te."sessionId" = ts.id
      WHERE ci."customerId" = ANY(${ids}) AND ci.type = 'anon_id' AND te.ts >= ${since} AND te.type IN ('custom', 'conversion') AND te.name IN ('price_view', 'payment_plan_view', 'unit_view', 'project_view', 'meeting_booking')
      GROUP BY 1, 2`,
    db.$queryRaw<{ cid: string; v: string }[]>`SELECT DISTINCT ON ("customerId") "customerId" AS cid, type AS v FROM "CustomerEvent" WHERE "customerId" = ANY(${ids}) AND type IN ('whatsapp_in', 'whatsapp_out') AND "occurredAt" >= ${since} ORDER BY "customerId", "occurredAt" DESC`,
    db.$queryRaw<{ cid: string; v: Date }[]>`SELECT "customerId" AS cid, max("occurredAt") AS v FROM "CustomerEvent" WHERE "customerId" = ANY(${ids}) AND type IN ('whatsapp_out', 'qualified', 'meeting_booked', 'meeting_attended', 'stage_change', 'note') GROUP BY 1`,
  ]);
  const cons = map(consent), last = map(lastWa), contact = map(lastContact);
  const lead = new Set(leadish.map((l) => l.cid));
  const sc = new Map<string, Person["probs"]>();
  for (const s of scores) sc.set(s.customerId, { ...(sc.get(s.customerId) ?? {}), [s.target]: s.probability });
  const cnt = new Map<string, Record<string, number>>();
  for (const c of counts) cnt.set(c.cid, { ...(cnt.get(c.cid) ?? {}), [c.type]: (cnt.get(c.cid)?.[c.type] ?? 0) + Number(c.n) });

  return customers.map((c) => {
    const k = cnt.get(c.id) ?? {};
    const p: Person = {
      stage: c.stage, intent: c.intentScore, consentAds: cons.get(c.id), fromLeadOrCrm: lead.has(c.id), probs: sc.get(c.id) ?? {},
      recent: { pricing: (k.whatsapp_pricing ?? 0) + (k.price_view ?? 0) + (k.payment_plan_view ?? 0), visitRequest: (k.whatsapp_meeting_request ?? 0) + (k.meeting_booking ?? 0), unitViews: k.unit_view ?? 0, projectViews: k.project_view ?? 0, noShow: k.meeting_no_show ?? 0 },
      waitingOnWhatsApp: last.get(c.id) === "whatsapp_in",
      daysSinceContact: contact.get(c.id) ? Math.floor((Date.now() - +contact.get(c.id)!) / DAY) : null,
    };
    return { id: c.id, name: c.name, stage: c.stage, intent: c.intentScore, purchaseProb: c.purchaseProb, projectIds: c.projectIds, ...nextBestAction(p) };
  });
}

export type Planned = Awaited<ReturnType<typeof planWorkspace>>[number] & Nba;

/** An audience rule that reaches the people an "ads" action is for (kept up to date like any audience). */
export function audienceForMessage(m: MessageStage): Group {
  const open = { kind: "stage" as const, in: ["visitor", "engaged", "lead", "qualified"] as ("visitor" | "engaged" | "lead" | "qualified")[] };
  switch (m) {
    case "pricing": return { op: "and", items: [open, { op: "or", items: [{ kind: "event", type: "price_view", days: 14 }, { kind: "event", type: "payment_plan_view", days: 14 }, { kind: "event", type: "whatsapp_pricing", days: 14 }] }] };
    case "units": return { op: "and", items: [open, { kind: "event", type: "unit_view", days: 14 }] };
    case "features": return { op: "and", items: [open, { kind: "event", type: "project_view", days: 14 }] };
    case "visit": return { op: "and", items: [open, { op: "or", items: [{ kind: "score", score: "intent", op: ">=", value: 70 }, { kind: "model", target: "purchase", op: ">=", value: 25 }] }] };
    case "reengage": return { op: "and", items: [{ kind: "stage", in: ["cold"] }] };
    case "owner": return { op: "and", items: [{ kind: "stage", in: ["purchase", "owner"] }] };
    default: return { op: "and", items: [{ kind: "stage", in: ["visitor", "engaged", "lead"] }] };
  }
}

export const FOLLOW_UP: Partial<Record<ActionKey, string>> = {
  call_now: "Call these hot leads", whatsapp_reply: "Answer these WhatsApp conversations", rebook: "Re-book these missed visits", remind_meeting: "Remind these people of their meeting",
  after_visit: "Follow up with these visitors", contract: "Move these reservations to contract",
};
