import { db } from "@/lib/db";
import { encrypt, randomToken } from "@/lib/crypto";
import { refreshCustomer } from "@/modules/customers/service";

/**
 * Demo workspaces only: a CRM history (qualification, meetings, reservations,
 * sales, lost) for older demo leads, as if Revenect had been connected for
 * months — so audiences, journeys and predictions have outcomes to work with.
 * Deterministic per lead.
 */

function rng(seed: string) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}

export async function isDemoClient(clientId: string) {
  return !!(await db.adConnection.findFirst({ where: { clientId, isDemo: true }, select: { id: true } }));
}

export async function loadDemoCrm(clientId: string, max = 800): Promise<{ people: number; events: number }> {
  if (!(await isDemoClient(clientId))) throw new Error("Demo CRM history is only for demo workspaces.");
  const conn = await db.crmConnection.findFirst({ where: { clientId, name: "Revenect (demo)" } })
    ?? await db.crmConnection.create({ data: { clientId, kind: "revenect", name: "Revenect (demo)", secretEnc: encrypt(randomToken(24)) } });
  const project = await db.project.findFirst({ where: { clientId }, orderBy: { createdAt: "asc" } })
    ?? await db.project.create({ data: { clientId, name: "Nile Heights", slug: "nile-heights", aliases: ["nile heights new cairo"], priceFrom: 3_500_000, priceTo: 12_000_000, currency: "EGP" } });
  const since = new Date(Date.now() - 10 * 86_400_000);
  const leads = await db.lead.findMany({
    where: { account: { connection: { clientId } }, customerId: { notIn: ["-", "deleted"] }, NOT: { customerId: null }, createdAt: { lt: since } },
    orderBy: { createdAt: "desc" }, take: max, select: { id: true, customerId: true, createdAt: true },
  });
  const webPlan = new Set((await db.$queryRaw<{ cid: string }[]>`
    SELECT DISTINCT ci."customerId" AS cid FROM "CustomerIdentifier" ci
    JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
    JOIN "TrackEvent" te ON te."sessionId" = ts.id
    WHERE ci."clientId" = ${clientId} AND ci.type = 'anon_id' AND te.name IN ('payment_plan_view', 'price_view')`).map((r) => r.cid));

  const rows: { clientId: string; customerId: string; source: string; type: string; occurredAt: Date; projectId: string | null; title: string; props: object; dedupKey: string }[] = [];
  const day = 86_400_000;
  const seen = new Set<string>();
  for (const l of leads) {
    const cid = l.customerId!;
    if (seen.has(cid)) continue;
    seen.add(cid);
    const r = rng(`demo-crm:${l.id}`);
    const boost = webPlan.has(cid) ? 0.25 : 0;
    // Demo leads repeat the same website visitors' signals: give some of them a pricing question on WhatsApp too.
    let t = +l.createdAt;
    const ev = (type: string, afterDays: number, props: object = {}) => {
      t += Math.max(1, Math.round(afterDays)) * day;
      if (t > Date.now()) return false;
      rows.push({ clientId, customerId: cid, source: "crm", type, occurredAt: new Date(t), projectId: project?.id ?? null, title: "", props: { agent: ["Omar", "Nada", "Karim"][Math.floor(r() * 3)], ...props }, dedupKey: `crm:demo-${l.id}-${type}` });
      return true;
    };
    ev("crm_lead", 0.5);
    if (r() < 0.12 + boost / 2) ev("whatsapp_pricing", 1 + r() * 3, { detail: "بكام الشقة؟ وايه نظام السداد؟" });
    if (r() > 0.38 + boost) { if (r() < 0.5) ev("lost", 5 + r() * 20, { lostReason: ["Budget", "Location", "Not reachable", "Bought elsewhere"][Math.floor(r() * 4)] }); continue; }
    if (!ev("qualified", 1 + r() * 6)) continue;
    if (r() > 0.45 + boost) { if (r() < 0.6) ev("lost", 7 + r() * 25, { lostReason: "Budget" }); continue; }
    if (!ev("meeting_booked", 2 + r() * 10)) continue;
    if (r() > 0.7) { ev("meeting_no_show", 3 + r() * 4); if (r() < 0.5) continue; }
    if (!ev("meeting_attended", 2 + r() * 8)) continue;
    if (r() > 0.38 + boost) continue;
    if (!ev("reservation", 3 + r() * 14, { value: 250_000, currency: "EGP" })) continue;
    if (r() < 0.65) ev("purchase", 10 + r() * 30, { value: Math.round(3_500_000 + r() * 6_000_000), currency: "EGP" });
  }
  for (let i = 0; i < rows.length; i += 2000) await db.customerEvent.createMany({ data: rows.slice(i, i + 2000), skipDuplicates: true });
  await db.crmConnection.update({ where: { id: conn.id }, data: { received: rows.length, lastEventAt: new Date() } });
  for (const cid of seen) await refreshCustomer(cid).catch(() => {});
  return { people: seen.size, events: rows.length };
}
