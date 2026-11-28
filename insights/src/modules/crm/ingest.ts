import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { recordEvent } from "@/modules/customers/events";
import { projectsOf, refreshCustomer } from "@/modules/customers/service";
import { matchProjects } from "@/modules/customers/profile";
import { identify } from "@/modules/identity/service";
import { mapRecord, records, type Mapping } from "./mapping";

/**
 * CRM records (webhook or CSV rows) → identity + timeline events. Worker-safe.
 * Revenect, or any CRM that can call a webhook, posts to
 * /api/v1/integrations/crm/{connectionId}/webhook.
 */

/** Accepts the HMAC signature header, a Bearer secret or ?token= (for CRMs that can only set a URL). */
export function authorised(secret: string, raw: string, h: { signature?: string | null; bearer?: string | null; token?: string | null }): boolean {
  const eq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  if (h.signature) {
    const want = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
    return eq(h.signature.trim(), want);
  }
  if (h.bearer) return eq(h.bearer, secret);
  if (h.token) return eq(h.token, secret);
  return false;
}

export type IngestResult = { accepted: number; duplicates: number; failed: { index: number; error: string }[] };

export async function ingestCrm(connectionId: string, body: unknown, opts: { maxRecords?: number } = {}): Promise<IngestResult> {
  const c = await db.crmConnection.findUniqueOrThrow({ where: { id: connectionId } });
  const mapping = (c.mapping as Mapping) ?? { fields: {}, stages: {} };
  const list = records(body).slice(0, opts.maxRecords ?? 500);
  const out: IngestResult = { accepted: 0, duplicates: 0, failed: [] };
  const touched = new Set<string>();
  const source = c.kind === "revenect" ? "revenect" : "crm";

  for (const [index, rec] of list.entries()) {
    const m = mapRecord(rec, { fields: mapping.fields ?? {}, stages: mapping.stages ?? {} });
    if (!m.ok) { out.failed.push({ index, error: m.reason }); await log(c.id, "ignored", "", null, m.reason); continue; }
    const it = m.item;
    try {
      // Profile details first (name, budget), then the event itself.
      const who = await identify({ clientId: c.clientId, companyId: c.companyId, ids: it.ids, source, at: it.occurredAt, profile: { name: it.name, budgetText: it.budget } });
      if (!who) throw new Error("Nothing in the record identifies a person.");
      // A WhatsApp message that names a project (by name or any spelling) is tagged with it.
      const mentioned = !it.project && it.type.startsWith("whatsapp") && it.properties.detail ? matchProjects(String(it.properties.detail), await projectsOf(c.clientId))[0] : undefined;
      const ev = { source: "crm", customerId: who.customerId, companyId: c.companyId, occurredAt: it.occurredAt, project: it.project || mentioned || undefined, value: it.value, currency: it.currency, title: it.title, properties: it.properties };
      const r = await recordEvent(c.clientId, { ...ev, eventId: `${c.id}:${it.eventId}`, type: it.type }, { refresh: false });
      // WhatsApp questions about prices or visits are buying signals of their own.
      for (const t of it.tags) await recordEvent(c.clientId, { ...ev, eventId: `${c.id}:${it.eventId}:${t}`, type: t === "pricing" ? "whatsapp_pricing" : "whatsapp_meeting_request" }, { refresh: false });
      if (r.duplicate) out.duplicates++; else out.accepted++;
      touched.add(r.customerId);
      await log(c.id, r.duplicate ? "duplicate" : "ok", it.type, r.customerId);
    } catch (e) {
      out.failed.push({ index, error: (e as Error).message });
      await log(c.id, "error", it.type, null, (e as Error).message);
    }
  }
  for (const id of touched) await refreshCustomer(id).catch(() => {});
  await db.crmConnection.update({ where: { id: c.id }, data: { received: { increment: out.accepted }, lastEventAt: new Date(), lastError: out.failed[0]?.error ?? "" } });
  return out;
}

async function log(connectionId: string, status: string, eventType: string, customerId: string | null, error = "") {
  await db.crmDelivery.create({ data: { connectionId, status, eventType, customerId, error: error.slice(0, 300) } }).catch(() => {});
}

export const secretOf = (c: { secretEnc: string }) => decrypt(c.secretEnc);
