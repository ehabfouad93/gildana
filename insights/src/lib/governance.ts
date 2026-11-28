import { db } from "@/lib/db";
import { purge } from "@/lib/events/store";

/**
 * Data retention: website sessions, page views, events and replays, CRM /
 * WhatsApp messages older than the workspace's retention (default 25 months)
 * are deleted nightly. Customer profiles and outcomes (meetings, sales) stay.
 * Worker-safe.
 */
export async function applyRetention(): Promise<{ sites: number; sessions: number; messages: number }> {
  const clients = await db.client.findMany({ select: { id: true, retentionMonths: true, companies: { select: { sites: { select: { id: true } } } } } });
  let sites = 0, sessions = 0, messages = 0;
  for (const c of clients) {
    const before = new Date();
    before.setUTCMonth(before.getUTCMonth() - Math.max(1, c.retentionMonths));
    for (const s of c.companies.flatMap((co) => co.sites)) {
      await purge(s.id, { before });
      const r = await db.trackSession.deleteMany({ where: { siteId: s.id, lastSeenAt: { lt: before } } }); // replays cascade
      sessions += r.count;
      sites++;
    }
    const m = await db.customerEvent.deleteMany({ where: { clientId: c.id, type: { in: ["whatsapp_in", "whatsapp_out"] }, occurredAt: { lt: before } } });
    messages += m.count;
  }
  return { sites, sessions, messages };
}

/** Everything held about one customer, for an access request (no other people's data, no secrets). */
export async function exportCustomer(clientId: string, customerId: string) {
  const c = await db.customer.findFirst({
    where: { id: customerId, clientId },
    include: { identifiers: { select: { type: true, display: true, verified: true, source: true, firstSeenAt: true, lastSeenAt: true } }, events: { orderBy: { occurredAt: "asc" } }, consents: true, scores: true, audiences: { include: { audience: { select: { name: true } } } }, journeys: { include: { journey: { select: { name: true } } } } },
  });
  if (!c) return null;
  const { decrypt } = await import("@/lib/crypto");
  const visitors = (await db.customerIdentifier.findMany({ where: { customerId, type: "anon_id" }, select: { visitorKey: true } })).map((v) => v.visitorKey).filter(Boolean) as string[];
  const sessions = visitors.length ? await db.trackSession.findMany({ where: { OR: visitors.map((k) => ({ siteId: k.split(":")[0], visitorId: k.split(":")[1] })) }, select: { startedAt: true, landingPath: true, channel: true, utmSource: true, utmCampaign: true, pageviews: true, device: true, country: true, city: true } }) : [];
  return {
    exportedAt: new Date().toISOString(),
    profile: { id: c.id, name: c.name, phone: c.phoneEnc ? `+${decrypt(c.phoneEnc)}` : null, email: c.emailEnc ? decrypt(c.emailEnc) : null, city: c.city, stage: c.stage, budget: c.budgetText || c.budget, firstSeenAt: c.firstSeenAt, lastSeenAt: c.lastSeenAt },
    identifiers: c.identifiers, consent: c.consents.map((x) => ({ purpose: x.purpose, status: x.status, source: x.source, at: x.at })),
    timeline: c.events.map((e) => ({ at: e.occurredAt, source: e.source, type: e.type, title: e.title, details: e.props })),
    websiteVisits: sessions, scores: c.scores.map((s) => ({ outcome: s.target, probability: s.probability, reasons: s.factors, at: s.scoredAt })),
    audiences: c.audiences.map((a) => ({ audience: a.audience.name, enteredAt: a.enteredAt, leftAt: a.leftAt })), journeys: c.journeys.map((j) => ({ journey: j.journey.name, step: j.step, exitedAt: j.exitedAt })),
  };
}

/** A deletion request also removes the person's website events (their browsers' sessions). */
export async function purgeCustomerWeb(customerId: string) {
  const visitors = (await db.customerIdentifier.findMany({ where: { customerId, type: "anon_id" }, select: { visitorKey: true } })).map((v) => v.visitorKey).filter(Boolean) as string[];
  for (const k of visitors) {
    const [siteId, visitorId] = [k.split(":")[0], k.split(":")[1]];
    const sessions = await db.trackSession.findMany({ where: { siteId, visitorId }, select: { id: true } });
    if (sessions.length) {
      await purge(siteId, { sessionIds: sessions.map((s) => s.id) });
      await db.trackSession.deleteMany({ where: { id: { in: sessions.map((s) => s.id) } } });
    }
  }
}
