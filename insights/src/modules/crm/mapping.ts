import { createHash } from "node:crypto";
import type { RawId } from "@/modules/identity/rules";

/**
 * CRM payload → lifecycle events. Pure and unit-tested. A mapping says where
 * each field sits in the CRM's JSON (dot paths) and which of their stage names
 * mean which step; the defaults understand common English and Arabic names.
 */

export const LIFECYCLE = ["crm_lead", "qualified", "meeting_booked", "meeting_attended", "meeting_no_show", "reservation", "purchase", "lost", "stage_change", "whatsapp_in", "whatsapp_out", "note"] as const;
export type Lifecycle = (typeof LIFECYCLE)[number];

export const FIELD_KEYS = ["eventId", "crmId", "phone", "email", "name", "stage", "occurredAt", "project", "budget", "value", "currency", "agent", "lostReason", "message", "direction", "type"] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

export type Mapping = { fields: Partial<Record<FieldKey, string>>; stages: Record<string, Lifecycle> };

export const DEFAULT_FIELDS: Record<FieldKey, string[]> = {
  eventId: ["event_id", "id", "activity_id", "history_id", "message_id"],
  crmId: ["lead_id", "contact_id", "customer_id", "crm_id", "lead.id", "contact.id"],
  phone: ["phone", "mobile", "phone_number", "whatsapp", "contact.phone", "lead.phone", "from"],
  email: ["email", "contact.email", "lead.email"],
  name: ["name", "full_name", "contact.name", "lead.name"],
  stage: ["stage", "status", "lead_status", "pipeline_stage", "stage_name"],
  occurredAt: ["occurred_at", "updated_at", "created_at", "timestamp", "date"],
  project: ["project", "project_name", "interested_project", "unit.project"],
  budget: ["budget"],
  value: ["value", "amount", "price", "deal_value", "unit_price"],
  currency: ["currency"],
  agent: ["agent", "sales_agent", "owner", "assigned_to", "agent.name"],
  lostReason: ["lost_reason", "reason"],
  message: ["message", "text", "body", "message.text"],
  direction: ["direction"],
  type: ["type", "event", "event_type"],
};

/** Stage names (lower-case, trimmed) → lifecycle step. */
export const DEFAULT_STAGES: Record<string, Lifecycle> = {
  "new": "crm_lead", "new lead": "crm_lead", "fresh": "crm_lead", "جديد": "crm_lead",
  "contacted": "qualified", "qualified": "qualified", "interested": "qualified", "follow up": "qualified", "مهتم": "qualified", "مؤهل": "qualified",
  "meeting": "meeting_booked", "meeting scheduled": "meeting_booked", "visit scheduled": "meeting_booked", "appointment": "meeting_booked", "site visit scheduled": "meeting_booked", "موعد": "meeting_booked", "زيارة": "meeting_booked",
  "meeting done": "meeting_attended", "visited": "meeting_attended", "attended": "meeting_attended", "site visit done": "meeting_attended", "تمت الزيارة": "meeting_attended",
  "no show": "meeting_no_show", "no-show": "meeting_no_show", "لم يحضر": "meeting_no_show",
  "reservation": "reservation", "reserved": "reservation", "eoi": "reservation", "deposit": "reservation", "حجز": "reservation",
  "sold": "purchase", "closed won": "purchase", "won": "purchase", "contract": "purchase", "contracted": "purchase", "purchase": "purchase", "تم البيع": "purchase", "تعاقد": "purchase",
  "lost": "lost", "closed lost": "lost", "not interested": "lost", "junk": "lost", "غير مهتم": "lost",
};

export function getPath(o: unknown, path: string): unknown {
  let cur: unknown = o;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function field(o: unknown, m: Mapping, k: FieldKey): string {
  const paths = m.fields[k] ? [m.fields[k]!] : DEFAULT_FIELDS[k];
  for (const p of paths) {
    const v = getPath(o, p);
    if (v != null && v !== "" && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) return String(v).trim();
  }
  return "";
}

/** The records in a webhook body: an array, { data: [...] }, { events: [...] }, { leads: [...] } or one object. */
export function records(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") for (const k of ["data", "events", "leads", "records", "items"]) { const v = (body as Record<string, unknown>)[k]; if (Array.isArray(v)) return v; }
  return body && typeof body === "object" ? [body] : [];
}

const PRICING = /(price|pricing|cost|how much|installment|instalment|down ?payment|payment plan|سعر|اسعار|أسعار|بكام|تقسيط|قسط|مقدم|خطة السداد|نظام السداد)/i;
const MEETING = /(visit|meeting|appointment|meet|book|site tour|زيارة|معاد|ميعاد|موعد|مقابلة|اقابل)/i;

/** Intent tags read from a WhatsApp message (keywords, English and Arabic). */
export function messageTags(text: string): string[] {
  const t: string[] = [];
  if (PRICING.test(text)) t.push("pricing");
  if (MEETING.test(text)) t.push("meeting_request");
  return t;
}

export type Mapped = {
  eventId: string; type: Lifecycle; occurredAt?: Date; ids: RawId[]; name: string; project: string; budget: string;
  value?: number; currency?: string; title?: string; properties: Record<string, string | number | null>; tags: string[];
};

/**
 * One CRM record → one lifecycle event (or a reason it was skipped). Records with
 * no stage, no message and no known type become "crm_lead" (contact created/updated).
 */
export function mapRecord(o: unknown, m: Mapping): { ok: true; item: Mapped } | { ok: false; reason: string } {
  const crmId = field(o, m, "crmId"), phone = field(o, m, "phone"), email = field(o, m, "email");
  if (!crmId && !phone && !email) return { ok: false, reason: "No CRM ID, phone or email in the record." };
  const stages = { ...DEFAULT_STAGES, ...Object.fromEntries(Object.entries(m.stages ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v])) };
  const stageLabel = field(o, m, "stage"), rawType = field(o, m, "type").toLowerCase(), message = field(o, m, "message");
  let type: Lifecycle;
  if (message || /whatsapp|message/.test(rawType)) type = /out|sent|agent/.test(field(o, m, "direction").toLowerCase()) ? "whatsapp_out" : "whatsapp_in";
  else if ((LIFECYCLE as readonly string[]).includes(rawType)) type = rawType as Lifecycle;
  else if (stageLabel) type = stages[stageLabel.toLowerCase()] ?? "stage_change";
  else type = "crm_lead";

  const at = field(o, m, "occurredAt");
  const d = at ? new Date(/^\d{10}$/.test(at) ? Number(at) * 1000 : /^\d{13}$/.test(at) ? Number(at) : at) : undefined;
  const value = Number(field(o, m, "value").replace(/[^\d.]/g, ""));
  const given = field(o, m, "eventId");
  // Without their own id, the same record sent twice gets the same id (content hash).
  const eventId = given ? `${crmId || phone || email}:${given}` : createHash("sha256").update(JSON.stringify(o)).digest("hex").slice(0, 32);
  const tags = type === "whatsapp_in" ? messageTags(message) : [];
  return {
    ok: true,
    item: {
      eventId, type, occurredAt: d && !Number.isNaN(+d) ? d : undefined,
      ids: [
        ...(crmId ? [{ type: "crm_id" as const, value: crmId }] : []),
        ...(phone ? [{ type: (type.startsWith("whatsapp") ? "whatsapp_id" : "phone") as RawId["type"], value: phone, verified: true }] : []),
        ...(email ? [{ type: "email" as const, value: email }] : []),
      ],
      name: field(o, m, "name"), project: field(o, m, "project"), budget: field(o, m, "budget"),
      value: Number.isFinite(value) && value > 0 ? value : undefined, currency: field(o, m, "currency").toUpperCase().slice(0, 3) || undefined,
      title: type === "stage_change" ? `CRM stage: ${stageLabel}` : undefined,
      properties: {
        stage: stageLabel || null, agent: field(o, m, "agent") || null, lostReason: field(o, m, "lostReason") || null,
        ...(message ? { detail: message.slice(0, 140), tags: tags.join(",") || null } : {}),
      },
      tags,
    },
  };
}

export { parseCsv } from "./csv";
