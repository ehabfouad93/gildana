import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
const { googlePayload, metaPayload, tiktokPayload } = await import("@/modules/conversions/send");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const o = { id: "ev1", name: "Purchase", at: new Date("2026-11-20T10:00:00Z"), value: 4_500_000, currency: "EGP" };
const p = { phones: ["201012345678"], emails: ["sara@x.com"], metaLeadIds: ["123456789"] };

describe("offline conversion payloads", () => {
  it("Meta: system_generated CRM event with hashed contacts, lead id and value", () => {
    const m = metaPayload(o, p);
    expect(m).toMatchObject({ event_name: "Purchase", action_source: "system_generated", event_id: "ev1", event_time: 1795168800 });
    expect(m.user_data).toEqual({ ph: [sha("201012345678")], em: [sha("sara@x.com")], lead_id: 123456789 });
    expect(m.custom_data).toMatchObject({ event_source: "crm", value: 4_500_000, currency: "EGP" });
  });
  it("Meta: no lead id when the lead isn't a Meta numeric id", () => {
    expect(metaPayload(o, { ...p, metaLeadIds: ["demo-1"] }).user_data).not.toHaveProperty("lead_id");
  });
  it("Google: enhanced conversions for leads with E.164 phone hash and order id", () => {
    const g = googlePayload(o, p, "customers/1/conversionActions/2");
    expect(g).toMatchObject({ conversionAction: "customers/1/conversionActions/2", conversionDateTime: "2026-11-20 10:00:00+00:00", orderId: "ev1", conversionValue: 4_500_000, currencyCode: "EGP" });
    expect(g.userIdentifiers).toEqual([{ hashedPhoneNumber: sha("+201012345678") }, { hashedEmail: sha("sara@x.com") }]);
  });
  it("TikTok: hashed user and value", () => {
    expect(tiktokPayload(o, p)).toMatchObject({ event: "Purchase", event_id: "ev1", user: { phone: [sha("+201012345678")], email: [sha("sara@x.com")] }, properties: { value: 4_500_000 } });
  });
});
