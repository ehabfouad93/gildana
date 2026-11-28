import { createHash } from "node:crypto";
import type { Platform } from "@prisma/client";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { fetchJson } from "@/lib/http";
import { setting } from "@/lib/settings";
import { connectorFor } from "@/platforms";
import { G } from "@/platforms/meta/write";
import { freshToken } from "@/worker/sync";

/**
 * CRM outcomes (qualified, meeting, reservation, purchase) sent back to the ad
 * platform as conversions, so its delivery optimises for buyers, not form fills.
 * Only events after the setting was created, only people of that account's
 * company (or with a lead from it), each event once. Worker-safe.
 */

export const OUTCOMES = ["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"] as const;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type Person = { phones: string[]; emails: string[]; metaLeadIds: string[] };
export type Outcome = { id: string; name: string; at: Date; value?: number; currency?: string };

/** Meta Conversions API body for CRM events (conversion leads integration). Pure. */
export function metaPayload(o: Outcome, p: Person) {
  return {
    event_name: o.name, event_time: Math.floor(o.at.getTime() / 1000), action_source: "system_generated", event_id: o.id,
    user_data: { ph: p.phones.map(sha), em: p.emails.map(sha), ...(p.metaLeadIds[0] && /^\d+$/.test(p.metaLeadIds[0]) ? { lead_id: Number(p.metaLeadIds[0]) } : {}) },
    custom_data: { event_source: "crm", lead_event_source: "Gildana Insights", ...(o.value ? { value: o.value, currency: o.currency ?? "USD" } : {}) },
  };
}

/** Google Ads enhanced conversion for leads (hashed contact details, no click id needed). Pure. */
export function googlePayload(o: Outcome, p: Person, conversionAction: string) {
  const dt = o.at.toISOString().replace("T", " ").slice(0, 19) + "+00:00";
  return {
    conversionAction, conversionDateTime: dt, orderId: o.id,
    ...(o.value ? { conversionValue: o.value, currencyCode: o.currency ?? "USD" } : {}),
    userIdentifiers: [...p.phones.map((v) => ({ hashedPhoneNumber: sha(`+${v}`) })), ...p.emails.map((v) => ({ hashedEmail: sha(v) }))].slice(0, 5),
  };
}

/** TikTok Events API (CRM event source). Pure. */
export function tiktokPayload(o: Outcome, p: Person) {
  return {
    event: o.name, event_time: Math.floor(o.at.getTime() / 1000), event_id: o.id,
    user: { phone: p.phones.map((v) => sha(`+${v}`)), email: p.emails.map(sha) },
    properties: o.value ? { value: o.value, currency: o.currency ?? "USD" } : {},
  };
}

async function sendOne(platform: Platform, token: string, account: { externalId: string; parentId: string | null }, destination: string, o: Outcome, p: Person): Promise<unknown> {
  if (platform === "META") {
    const body = new URLSearchParams({ access_token: token, data: JSON.stringify([metaPayload(o, p)]) });
    return fetchJson(`${G()}/${destination}/events`, { method: "POST", body, tries: 1 });
  }
  if (platform === "GOOGLE") {
    const h: Record<string, string> = { Authorization: `Bearer ${token}`, "developer-token": setting("GOOGLE_ADS_DEVELOPER_TOKEN") ?? "", "content-type": "application/json" };
    const login = account.parentId || setting("GOOGLE_ADS_LOGIN_CUSTOMER_ID");
    if (login) h["login-customer-id"] = login.replace(/-/g, "");
    const cid = account.externalId.replace(/-/g, "");
    const r: any = await fetchJson(`https://googleads.googleapis.com/${setting("GOOGLE_ADS_API_VERSION") || "v17"}/customers/${cid}:uploadClickConversions`, {
      method: "POST", headers: h, body: JSON.stringify({ conversions: [googlePayload(o, p, destination)], partialFailure: true }), tries: 1,
    });
    if (r?.partialFailureError) throw new Error(`Google: ${r.partialFailureError.message ?? "partial failure"}`);
    return r;
  }
  if (platform === "TIKTOK") {
    const r: any = await fetchJson("https://business-api.tiktok.com/open_api/v1.3/event/track/", {
      method: "POST", headers: { "Access-Token": token, "content-type": "application/json" },
      body: JSON.stringify({ event_source: "crm", event_source_id: destination, data: [tiktokPayload(o, p)] }), tries: 1,
    });
    if (r.code !== 0) throw new Error(`TikTok: ${r.message} (${r.code})`);
    return r;
  }
  throw new Error(`${platform} offline conversions aren't supported.`);
}

/** Worker: sends what's new for every enabled setting. Returns how many were sent. */
export async function sendConversions(budgetMs = 15_000): Promise<number> {
  const started = Date.now();
  const settings = await db.conversionSetting.findMany({ where: { enabled: true }, include: { account: { include: { connection: true } } } });
  let n = 0;
  for (const s of settings) {
    if (Date.now() - started > budgetMs) break;
    const map = (s.events as Record<string, string>) ?? {};
    const types = Object.keys(map).filter((k) => map[k]);
    if (!types.length) continue;
    const due = await db.$queryRaw<{ id: string }[]>`
      SELECT e.id FROM "CustomerEvent" e JOIN "Customer" c ON c.id = e."customerId"
      WHERE e."clientId" = ${s.clientId} AND e.type = ANY(${types}) AND e."occurredAt" >= ${s.since}
        AND (c."companyId" = ${s.account.companyId ?? "-"} OR EXISTS (SELECT 1 FROM "Lead" l WHERE l."customerId" = c.id AND l."accountId" = ${s.accountId}))
        AND NOT EXISTS (SELECT 1 FROM "ConversionSend" x WHERE x."settingId" = ${s.id} AND x."eventId" = e.id)
      ORDER BY e."occurredAt" ASC LIMIT 100`;
    const events = await db.customerEvent.findMany({
      where: { id: { in: due.map((d) => d.id) } }, orderBy: { occurredAt: "asc" },
      include: { customer: { include: { identifiers: { where: { type: { in: ["phone", "email", "whatsapp_id"] } } } } } },
    });
    const leadIds = new Map<string, string[]>();
    for (const l of await db.lead.findMany({ where: { platform: "META", customerId: { in: [...new Set(events.map((e) => e.customerId))] } }, select: { customerId: true, externalId: true } }))
      leadIds.set(l.customerId!, [...(leadIds.get(l.customerId!) ?? []), l.externalId]);
    if (!events.length) continue;
    const conn = s.account.connection;
    let token = "";
    try { token = conn.isDemo ? "" : await freshToken(conn, connectorFor(s.platform, conn.isDemo)); }
    catch (e) { await db.conversionSetting.update({ where: { id: s.id }, data: { lastError: (e as Error).message.slice(0, 300) } }); continue; }
    for (const e of events) {
      const ids = e.customer.identifiers.filter((i) => i.valueEnc);
      const p: Person = {
        phones: [...new Set(ids.filter((i) => i.type !== "email").map((i) => decrypt(i.valueEnc!)))], emails: ids.filter((i) => i.type === "email").map((i) => decrypt(i.valueEnc!)),
        metaLeadIds: leadIds.get(e.customerId) ?? [],
      };
      const props = (e.props as Record<string, unknown>) ?? {};
      const o: Outcome = { id: e.id, name: map[e.type], at: e.occurredAt, value: Number(props.value) || undefined, currency: typeof props.currency === "string" ? props.currency : undefined };
      try {
        if (!p.phones.length && !p.emails.length && !p.metaLeadIds.length) throw new Error("No phone, email or lead id to match on.");
        const response = conn.isDemo ? { demo: true, would_send: s.platform === "META" ? metaPayload(o, { ...p, phones: [], emails: [] }).event_name : o.name } : await sendOne(s.platform, token, s.account, s.destination, o, p);
        await db.conversionSend.create({ data: { settingId: s.id, eventId: e.id, status: "ok", response: JSON.parse(JSON.stringify(response ?? null)) } });
        n++;
      } catch (err) {
        const msg = (err as Error).message.slice(0, 300);
        await db.conversionSend.create({ data: { settingId: s.id, eventId: e.id, status: /No phone/.test(msg) ? "skipped" : "error", error: msg } });
        await db.conversionSetting.update({ where: { id: s.id }, data: { lastError: msg } });
      }
    }
    await db.conversionSetting.update({ where: { id: s.id }, data: { sent: await db.conversionSend.count({ where: { settingId: s.id, status: "ok" } }), lastSentAt: new Date() } });
  }
  return n;
}
