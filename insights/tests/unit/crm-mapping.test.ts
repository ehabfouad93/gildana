import { describe, expect, it } from "vitest";
import { mapRecord, messageTags, parseCsv, records } from "@/modules/crm/mapping";

const none = { fields: {}, stages: {} };

describe("CRM records → lifecycle events", () => {
  it("maps common stage names (English and Arabic)", () => {
    const r = (stage: string) => { const m = mapRecord({ lead_id: "R1", phone: "0101", stage }, none); return m.ok ? m.item.type : m.reason; };
    expect(r("Meeting Scheduled")).toBe("meeting_booked");
    expect(r("حجز")).toBe("reservation");
    expect(r("Closed Won")).toBe("purchase");
    expect(r("Something custom")).toBe("stage_change");
  });
  it("custom stage names and field paths", () => {
    const m = mapRecord({ data: { ref: "X9", tel: "01012345678", phase: "Hot" } }, { fields: { crmId: "data.ref", phone: "data.tel", stage: "data.phase" }, stages: { hot: "qualified" } });
    expect(m.ok && m.item.type).toBe("qualified");
    expect(m.ok && m.item.ids.map((i) => i.type)).toEqual(["crm_id", "phone"]);
  });
  it("needs something that identifies the person", () => {
    expect(mapRecord({ stage: "new" }, none)).toEqual({ ok: false, reason: expect.stringMatching(/No CRM ID/) });
  });
  it("same record twice → same event id (deduplicated)", () => {
    const a = mapRecord({ lead_id: "R1", stage: "lost" }, none), b = mapRecord({ lead_id: "R1", stage: "lost" }, none);
    expect(a.ok && b.ok && a.item.eventId === b.item.eventId).toBe(true);
  });
  it("WhatsApp messages: direction, phone as WhatsApp id, intent tags", () => {
    const m = mapRecord({ contact_id: "R2", from: "+201000000001", message: "بكام الشقة؟ وعايز ميعاد زيارة", direction: "inbound" }, none);
    expect(m.ok && m.item.type).toBe("whatsapp_in");
    expect(m.ok && m.item.ids.find((i) => i.type === "whatsapp_id")).toBeTruthy();
    expect(m.ok && m.item.tags).toEqual(["pricing", "meeting_request"]);
    expect(messageTags("What is the down payment?")).toEqual(["pricing"]);
  });
  it("values and dates", () => {
    const m = mapRecord({ lead_id: "R3", stage: "sold", amount: "4,500,000", currency: "egp", updated_at: "1764320000" }, none);
    expect(m.ok && m.item.value).toBe(4_500_000);
    expect(m.ok && m.item.currency).toBe("EGP");
    expect(m.ok && m.item.occurredAt?.getUTCFullYear()).toBe(2025);
  });
  it("finds the records in common body shapes", () => {
    expect(records([{ a: 1 }, { a: 2 }])).toHaveLength(2);
    expect(records({ data: [{ a: 1 }] })).toHaveLength(1);
    expect(records({ a: 1 })).toHaveLength(1);
  });
});

describe("CSV", () => {
  it("quotes, commas inside quotes, semicolons, BOM", () => {
    expect(parseCsv('﻿name,phone,notes\n"Ali, Sara",0101,"said ""hi"""\n')).toEqual([{ name: "Ali, Sara", phone: "0101", notes: 'said "hi"' }]);
    expect(parseCsv("a;b\r\n1;2\r\n")).toEqual([{ a: "1", b: "2" }]);
  });
});
