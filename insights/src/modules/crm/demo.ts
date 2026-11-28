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
  // Spread over the whole history (not only the newest), so long outcomes like purchases have time to happen.
  const all = await db.lead.findMany({
    where: { account: { connection: { clientId } }, customerId: { notIn: ["-", "deleted"] }, NOT: { customerId: null }, createdAt: { lt: since } },
    orderBy: { createdAt: "desc" }, select: { id: true, customerId: true, createdAt: true },
  });
  const step = Math.max(1, Math.floor(all.length / max));
  const leads = all.filter((_, i) => i % step === 0).slice(0, max);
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
  await loadDemoWhatsApp(clientId);
  return { people: seen.size, events: rows.length };
}

const ASK = ["السلام عليكم، عايز أعرف أسعار الشقق", "What is the down payment for a 2-bed?", "ممكن تفاصيل نظام التقسيط؟", "Is there a villa available in Nile Heights?", "عايز ميعاد زيارة للموقع يوم الجمعة", "Can I visit the show units this week?", "Hi, I saw your ad"];
const REPLY = ["أهلاً بحضرتك، الأسعار تبدأ من 3.5 مليون", "Hello! The down payment starts at 10%.", "Sure — sending the payment plan now.", "Yes, would you like to book a visit?"];

/** Demo WhatsApp conversations (through the demo Revenect connection): answered at different speeds, a few still waiting. */
export async function loadDemoWhatsApp(clientId: string): Promise<number> {
  const leads = await db.lead.findMany({ where: { account: { connection: { clientId } }, customerId: { notIn: ["-", "deleted"] }, NOT: { customerId: null } }, orderBy: { createdAt: "desc" }, take: 1500, select: { id: true, customerId: true, createdAt: true } });
  const project = await db.project.findFirst({ where: { clientId }, orderBy: { createdAt: "asc" } });
  const rows: { clientId: string; customerId: string; source: string; type: string; occurredAt: Date; projectId: string | null; title: string; props: object; dedupKey: string }[] = [];
  const touched = new Set<string>();
  for (const l of leads) {
    const r = rng(`demo-wa:${l.id}`);
    if (r() > 0.22) continue;
    const cid = l.customerId!;
    let t = +l.createdAt + Math.round(r() * 120) * 60_000;
    const agent = ["Omar", "Nada", "Karim"][Math.floor(r() * 3)];
    const fast = r() < 0.55;
    for (let i = 0, turns = 1 + Math.floor(r() * 3); i < turns && t < Date.now(); i++) {
      const text = ASK[Math.floor(r() * ASK.length)];
      rows.push({ clientId, customerId: cid, source: "crm", type: "whatsapp_in", occurredAt: new Date(t), projectId: /Nile|villa|شقق|show/i.test(text) ? project?.id ?? null : null, title: "", props: { detail: text, agent }, dedupKey: `crm:demo-wa-${l.id}-${i}-in` });
      if (/أسعار|price|down payment|تقسيط/i.test(text)) rows.push({ clientId, customerId: cid, source: "crm", type: "whatsapp_pricing", occurredAt: new Date(t), projectId: null, title: "", props: { agent }, dedupKey: `crm:demo-wa-${l.id}-${i}-p` });
      if (/زيارة|visit/i.test(text)) rows.push({ clientId, customerId: cid, source: "crm", type: "whatsapp_meeting_request", occurredAt: new Date(t), projectId: null, title: "", props: { agent }, dedupKey: `crm:demo-wa-${l.id}-${i}-m` });
      const wait = (fast ? 2 + r() * 14 : 45 + r() * 600) * 60_000;
      if (t + wait > Date.now()) break; // recent ones are still waiting for a reply
      t += wait;
      rows.push({ clientId, customerId: cid, source: "crm", type: "whatsapp_out", occurredAt: new Date(t), projectId: null, title: "", props: { detail: REPLY[Math.floor(r() * REPLY.length)], agent }, dedupKey: `crm:demo-wa-${l.id}-${i}-out` });
      t += (30 + r() * 600) * 60_000;
    }
    // Fast answers lead to visits more often in the demo, as they tend to in real sales teams.
    if (+l.createdAt < Date.now() - 5 * 86_400_000 && r() < (fast ? 0.3 : 0.12)) rows.push({ clientId, customerId: cid, source: "crm", type: "meeting_booked", occurredAt: new Date(t + 86_400_000), projectId: project?.id ?? null, title: "", props: { agent }, dedupKey: `crm:demo-wa-${l.id}-meeting` });
    touched.add(cid);
  }
  for (let i = 0; i < rows.length; i += 2000) await db.customerEvent.createMany({ data: rows.slice(i, i + 2000).filter((x) => x.occurredAt.getTime() <= Date.now()), skipDuplicates: true });
  for (const cid of touched) await refreshCustomer(cid).catch(() => {});
  return touched.size;
}
