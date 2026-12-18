import { describe, expect, it } from "vitest";
import { adSpendLabel, clientIp, isJoinStatus, joinFormOrigins, joinReturnUrl, joinSummary, parseJoinForm } from "@/lib/join-request";

const form = (o: Record<string, string | string[]>) => {
  const get = (k: string) => { const v = o[k]; return Array.isArray(v) ? v[0] ?? "" : v ?? ""; };
  const getAll = (k: string) => { const v = o[k]; return Array.isArray(v) ? v : v ? [v] : []; };
  return parseJoinForm(get, getAll);
};

describe("join request form", () => {
  it("accepts a filled-in form and cleans it", () => {
    const r = form({ name: "  Mona   Adel ", email: "Mona@Example.COM", kind: "agency", adSpend: "5k_25k", platforms: ["META", "GOOGLE", "META", "MYSPACE"], about: "Three brands" });
    expect(r.ok).toBe(true);
    if (r.ok !== true) return;
    expect(r.data.name).toBe("Mona Adel");
    expect(r.data.email).toBe("mona@example.com");
    expect(r.data.kind).toBe("agency");
    expect(r.data.adSpend).toBe("5k_25k");
    expect(r.data.platforms).toEqual(["META", "GOOGLE"]);
  });
  it("needs a name and a valid email", () => {
    expect(form({ name: "", email: "a@b.co" })).toEqual({ ok: false, error: "Please tell us your name." });
    expect(form({ name: "A", email: "not-an-email" }).ok).toBe(false);
  });
  it("drops unknown choices instead of storing them", () => {
    const r = form({ name: "A", email: "a@b.co", kind: "pirate", adSpend: "a lot" });
    expect(r.ok === true && r.data.kind).toBe("brand");
    expect(r.ok === true && r.data.adSpend).toBe("");
  });
  it("cuts long values to the column limits", () => {
    const r = form({ name: "x".repeat(500), email: "a@b.co", about: "y".repeat(5000), utm_source: "z".repeat(300) });
    expect(r.ok === true && r.data.name.length).toBe(120);
    expect(r.ok === true && r.data.about.length).toBe(2000);
    expect(r.ok === true && r.data.utmSource.length).toBe(100);
  });
  it("treats a filled honeypot as a bot", () => {
    expect(form({ name: "A", email: "a@b.co", hp_website: "http://spam" })).toEqual({ ok: "bot" });
  });
});

describe("join request helpers", () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
  it("uses the proxy's own address, not the client-supplied left of X-Forwarded-For", () => {
    expect(clientIp(h({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(h({ "x-real-ip": "198.51.100.7", "x-forwarded-for": "1.2.3.4" }))).toBe("198.51.100.7");
    expect(clientIp(h({}))).toBe("");
  });
  it("knows the statuses and nothing from Object's prototype", () => {
    expect(isJoinStatus("new")).toBe(true);
    expect(isJoinStatus("converted")).toBe(true);
    expect(isJoinStatus("toString")).toBe(false);
    expect(isJoinStatus("spam")).toBe(false);
  });
  it("writes a readable summary for the alert email", () => {
    const r = form({ name: "A", email: "a@b.co", adSpend: "over_100k", platforms: ["TIKTOK"] });
    if (r.ok !== true) throw new Error("expected ok");
    const s = joinSummary(r.data, (p) => (p === "TIKTOK" ? "TikTok" : p));
    expect(s).toContain("Monthly ad spend: " + adSpendLabel("over_100k"));
    expect(s).toContain("Advertises on: TikTok");
    expect(s).toContain("(no message)");
  });
});

describe("Gildana website form: where to send the visitor back", () => {
  const allowed = ["https://gildana.net", "https://www.gildana.net"];
  it("returns to the allowed page with the result and the #insights section", () => {
    expect(joinReturnUrl("https://gildana.net/?utm_source=x", allowed, { sent: true, error: null })).toBe("https://gildana.net/?utm_source=x&join=sent#insights");
    const bad = new URL(joinReturnUrl("https://www.gildana.net/index.php?join=sent", allowed, { sent: false, error: "Please tell us your name." })!);
    expect(bad.searchParams.getAll("join")).toEqual(["error"]);
    expect(bad.searchParams.get("msg")).toBe("Please tell us your name.");
  });
  it("never redirects to another site", () => {
    for (const r of ["https://evil.example/", "https://gildana.net.evil.example/", "javascript:alert(1)", "//evil.example", "", "not a url"]) {
      expect(joinReturnUrl(r, allowed, { sent: true, error: null })).toBeNull();
    }
  });
  it("reads the allowed origins from the setting", () => {
    expect(joinFormOrigins("https://a.com/, https://b.com")).toEqual(["https://a.com", "https://b.com"]);
    expect(joinFormOrigins(undefined)).toEqual(allowed);
  });
});
