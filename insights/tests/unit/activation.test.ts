import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));
const { google, meta, tiktok, demo } = await import("@/modules/activation/adapters");
const { mayActivate } = await import("@/modules/activation/sync");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("who may be sent to an ad platform", () => {
  it("never someone who said no", () => {
    expect(mayActivate("leads_ok", "denied", ["meta lead"])).toBe(false);
  });
  it("always someone who said yes", () => {
    expect(mayActivate("strict", "granted", ["website"])).toBe(true);
  });
  it("leads_ok: ad-lead, CRM and API contacts yes; website-only visitors need consent", () => {
    expect(mayActivate("leads_ok", undefined, ["meta lead"])).toBe(true);
    expect(mayActivate("leads_ok", undefined, ["revenect"])).toBe(true);
    expect(mayActivate("leads_ok", undefined, ["website"])).toBe(false);
  });
  it("strict: only recorded consent", () => {
    expect(mayActivate("strict", undefined, ["meta lead"])).toBe(false);
  });
});

describe("each platform's hash format", () => {
  it("Meta hashes digits with country code, no plus", () => {
    expect(meta.hash("phone", "201012345678")).toBe(sha("201012345678"));
  });
  it("Google and TikTok hash E.164 with the plus", () => {
    expect(google.hash("phone", "201012345678")).toBe(sha("+201012345678"));
    expect(tiktok.hash("phone", "201012345678")).toBe(sha("+201012345678"));
  });
  it("emails are hashed as normalised everywhere", () => {
    for (const a of [meta, google, tiktok]) expect(a.hash("email", "sara@x.com")).toBe(sha("sara@x.com"));
  });
  it("the demo destination never reports a match count", async () => {
    const s = await demo.size({ token: "", accountExternalId: "x", parentId: null, demo: true }, "id");
    expect(s.low).toBeNull();
  });
});

describe("DV360 Customer Match", async () => {
  const { dv360 } = await import("@/modules/activation/adapters");
  it("hashes like Google (E.164 with plus)", () => {
    expect(dv360.hash("phone", "201012345678")).toBe(sha("+201012345678"));
  });
});
