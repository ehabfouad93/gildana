import { PLATFORMS } from "@/lib/platforms";

/**
 * "Request to join": the form on the landing page (/) and on its own page
 * (/request, the link to put in ads, bios and email signatures).
 *
 * Gildana opens each workspace itself, so the public front door is a request
 * that lands in Admin → Join requests, where it is worked New → Contacted →
 * Converted (a workspace is opened from it) or Declined.
 *
 * This file is plain logic with no database or Next.js imports, so it can be
 * unit-tested; the server action in src/app/actions/join.ts does the saving.
 */

export const JOIN_STATUSES = { new: "New", contacted: "Contacted", converted: "Converted", declined: "Declined" } as const;
export type JoinStatus = keyof typeof JOIN_STATUSES;
export const isJoinStatus = (s: string): s is JoinStatus => s in JOIN_STATUSES && Object.prototype.hasOwnProperty.call(JOIN_STATUSES, s);

export const AD_SPEND = [
  { value: "under_5k", label: "Under $5,000 a month" },
  { value: "5k_25k", label: "$5,000 – $25,000 a month" },
  { value: "25k_100k", label: "$25,000 – $100,000 a month" },
  { value: "over_100k", label: "Over $100,000 a month" },
  { value: "not_yet", label: "Not advertising yet" },
] as const;

export const adSpendLabel = (v: string) => AD_SPEND.find((a) => a.value === v)?.label ?? "";

/** Where a request was sent from: the landing page, /request, or the Gildana website's form. */
export type JoinSource = "landing" | "link" | "site";
export const JOIN_SOURCE_LABEL: Record<string, string> = { landing: "Landing page", link: "/request link", site: "Gildana website" };

/** Sites allowed to post the form to /api/join and be sent back to: JOIN_FORM_ORIGINS, comma-separated. */
export function joinFormOrigins(env = process.env.JOIN_FORM_ORIGINS): string[] {
  return (env ?? "https://gildana.net,https://www.gildana.net").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
}

/**
 * Where to send the visitor after the Gildana website's form: back to the page
 * they came from, with ?join=sent or ?join=error&msg=…, and to its #insights
 * section. Only pages on an allowed origin, so the endpoint can't redirect anywhere.
 */
export function joinReturnUrl(ret: string, allowed: string[], result: { sent: boolean; error: string | null }): string | null {
  let u: URL;
  try { u = new URL(ret); } catch { return null; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !allowed.includes(u.origin)) return null;
  u.searchParams.delete("join"); u.searchParams.delete("msg");
  u.searchParams.set("join", result.sent ? "sent" : "error");
  if (!result.sent && result.error) u.searchParams.set("msg", result.error.slice(0, 200));
  u.hash = "insights";
  return u.toString();
}

/** Requests one network address may send in an hour: plenty for a person, too few to flood the inbox. */
export const JOIN_PER_IP_PER_HOUR = 5;

export type JoinInput = {
  name: string; email: string; jobTitle: string; company: string; phone: string; website: string;
  kind: "brand" | "agency"; adSpend: string; platforms: string[]; about: string;
  utmSource: string; utmMedium: string; utmCampaign: string; referrer: string;
};

export type JoinParse = { ok: true; data: JoinInput } | { ok: false; error: string } | { ok: "bot" };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Reads and cleans the form. A filled-in honeypot means a bot: accepted silently so it doesn't retry. */
export function parseJoinForm(get: (k: string) => string, getAll: (k: string) => string[]): JoinParse {
  const t = (k: string, max: number) => get(k).trim().replace(/\s+/g, " ").slice(0, max);
  if (get("hp_website").trim() !== "") return { ok: "bot" };

  const name = t("name", 120);
  const email = t("email", 190).toLowerCase();
  if (!name) return { ok: false, error: "Please tell us your name." };
  if (!EMAIL.test(email)) return { ok: false, error: "Please enter a valid work email." };

  const spend = get("adSpend");
  const platforms = [...new Set(getAll("platforms"))].filter((p) => (PLATFORMS as string[]).includes(p));
  return {
    ok: true,
    data: {
      name, email,
      jobTitle: t("jobTitle", 120),
      company: t("company", 150),
      phone: t("phone", 32),
      website: t("site", 200),
      kind: get("kind") === "agency" ? "agency" : "brand",
      adSpend: AD_SPEND.some((a) => a.value === spend) ? spend : "",
      platforms,
      about: get("about").trim().slice(0, 2000),
      utmSource: t("utm_source", 100),
      utmMedium: t("utm_medium", 100),
      utmCampaign: t("utm_campaign", 100),
      referrer: t("ref", 255),
    },
  };
}

/**
 * The visitor's address. Behind a proxy the left of X-Forwarded-For is whatever
 * the client sent, so the right-most entry (added by our own proxy) is used.
 */
export function clientIp(h: { get(name: string): string | null }): string {
  const real = (h.get("x-real-ip") ?? "").trim();
  if (real) return real.slice(0, 45);
  const xff = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return (xff[xff.length - 1] ?? "").slice(0, 45);
}

/** The plain-text summary used in the admin alert email. */
export function joinSummary(d: JoinInput, platformLabel: (p: string) => string): string {
  return [
    `Name: ${d.name}`,
    `Job title: ${d.jobTitle || "—"}`,
    `Email: ${d.email}`,
    `Business: ${d.company || "—"} (${d.kind === "agency" ? "agency, several brands" : "one business"})`,
    `Website: ${d.website || "—"}`,
    `WhatsApp / phone: ${d.phone || "—"}`,
    `Monthly ad spend: ${adSpendLabel(d.adSpend) || "—"}`,
    `Advertises on: ${d.platforms.map(platformLabel).join(", ") || "—"}`,
    "",
    d.about || "(no message)",
  ].join("\n");
}
