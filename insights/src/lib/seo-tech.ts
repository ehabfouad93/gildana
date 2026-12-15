import type { Issue, PageData } from "@/lib/seo";

/**
 * Deeper technical SEO checks over a whole crawl: broken links, redirect
 * chains, sitemap coverage, near-duplicate pages, structured-data errors,
 * hreflang, depth and mixed content. Pure functions; the crawler
 * (src/worker/seo.ts) supplies the inputs.
 */

export const TECH_LABEL: Record<string, string> = {
  broken_internal: "Links to a broken page on the site", broken_external: "Links to a broken page on another site",
  redirect_chain: "Redirect chain (2+ hops)", internal_redirect_link: "Internal link points to a redirect",
  sitemap_broken: "Sitemap lists a page that doesn't load", sitemap_redirect: "Sitemap lists a redirect", sitemap_noindex: "Sitemap lists a noindex page",
  not_in_sitemap: "Indexable page missing from the sitemap", near_duplicate: "Near-duplicate content",
  schema_invalid: "Structured data isn't valid JSON", schema_fields: "Structured data missing required fields",
  hreflang_code: "Invalid hreflang code", hreflang_return: "hreflang without a return link", hreflang_self: "hreflang set without a self-reference",
  deep_page: "Page is more than 3 clicks from the start", mixed_content: "Insecure (http://) resources on an https page",
};

const norm = (u: string) => u.replace(/#.*$/, "").replace(/\/$/, "");

// ───────── structured data ─────────

/** Properties Google needs (or strongly expects) for rich results, per type. */
const REQUIRED: Record<string, string[]> = {
  Organization: ["name", "url"], LocalBusiness: ["name", "address"], RealEstateAgent: ["name", "address"],
  Product: ["name", "offers|review|aggregateRating"], Offer: ["price|priceSpecification", "priceCurrency|priceSpecification"],
  Article: ["headline", "datePublished"], BlogPosting: ["headline", "datePublished"], NewsArticle: ["headline", "datePublished"],
  FAQPage: ["mainEntity"], Question: ["name", "acceptedAnswer"], BreadcrumbList: ["itemListElement"],
  Event: ["name", "startDate", "location"], Recipe: ["name", "image"], VideoObject: ["name", "thumbnailUrl", "uploadDate"],
  JobPosting: ["title", "datePosted", "hiringOrganization"], Course: ["name", "description"], WebSite: ["name", "url"],
};

export function schemaMissing(o: Record<string, unknown>): { type: string; missing: string[] } | null {
  const types = ([] as unknown[]).concat(o["@type"] ?? []).filter((t): t is string => typeof t === "string");
  for (const t of types) {
    const req = REQUIRED[t];
    if (!req) continue;
    const missing = req.filter((alts) => !alts.split("|").some((k) => o[k] != null && o[k] !== "" && !(Array.isArray(o[k]) && !(o[k] as unknown[]).length)));
    if (t === "FAQPage" && !missing.length) {
      const qs = ([] as unknown[]).concat(o.mainEntity ?? []) as Record<string, unknown>[];
      if (qs.some((q) => !q?.name || !q?.acceptedAnswer)) missing.push("mainEntity[].name / acceptedAnswer");
    }
    if (missing.length) return { type: t, missing };
  }
  return null;
}

// ───────── hreflang ─────────

/** ISO 639-1 (two-letter) language, optional script and ISO 3166 region, or x-default — the forms Google accepts. */
export const validHreflang = (c: string) => /^(x-default|[a-z]{2}(-[A-Za-z]{4})?(-([A-Za-z]{2}|\d{3}))?)$/i.test(c);

export function hreflangIssues(pages: PageData[]): { url: string; issue: Issue }[] {
  const out: { url: string; issue: Issue }[] = [];
  const byUrl = new Map(pages.map((p) => [norm(p.url), p]));
  for (const p of pages) {
    if (!p.hreflangLinks?.length) continue;
    const bad = p.hreflangLinks.filter((h) => !validHreflang(h.lang)).map((h) => h.lang);
    if (bad.length) out.push({ url: p.url, issue: { code: "hreflang_code", severity: "warning", detail: bad.join(", ") } });
    if (!p.hreflangLinks.some((h) => norm(h.href) === norm(p.url))) out.push({ url: p.url, issue: { code: "hreflang_self", severity: "notice" } });
    for (const h of p.hreflangLinks) {
      if (norm(h.href) === norm(p.url)) continue;
      const other = byUrl.get(norm(h.href));
      if (other && !other.hreflangLinks?.some((x) => norm(x.href) === norm(p.url))) out.push({ url: p.url, issue: { code: "hreflang_return", severity: "warning", detail: `${h.lang} → ${h.href} doesn't link back` } });
    }
  }
  return out;
}

// ───────── near-duplicates (SimHash over 3-word shingles) ─────────

function fnv(s: string): [number, number] {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822519) ^ (b >>> 13); }
  return [a >>> 0, b >>> 0];
}

export function simhash(text: string): [number, number] {
  const w = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const v = new Array(64).fill(0);
  for (let i = 0; i + 2 < w.length; i++) {
    const [a, b] = fnv(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
    for (let k = 0; k < 32; k++) { v[k] += (a >>> k) & 1 ? 1 : -1; v[32 + k] += (b >>> k) & 1 ? 1 : -1; }
  }
  let a = 0, b = 0;
  for (let k = 0; k < 32; k++) { if (v[k] > 0) a |= 1 << k; if (v[32 + k] > 0) b |= 1 << k; }
  return [a >>> 0, b >>> 0];
}
const pop = (x: number) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
export const hamming = (x: [number, number], y: [number, number]) => pop((x[0] ^ y[0]) >>> 0) + pop((x[1] ^ y[1]) >>> 0);

/** Pages whose text is near-identical (≤ 3 of 64 bits differ) — only pages with enough text to judge. */
export function nearDuplicates(pages: PageData[], maxDistance = 3): { url: string; issue: Issue }[] {
  const ok = pages.filter((p) => p.status < 300 && !p.redirectTo && p.wordCount >= 150).slice(0, 3000);
  const h = ok.map((p) => simhash(p.text));
  const dup = new Map<number, string[]>();
  for (let i = 0; i < ok.length; i++) for (let j = i + 1; j < ok.length; j++) {
    if (hamming(h[i], h[j]) <= maxDistance) { dup.set(i, [...(dup.get(i) ?? []), ok[j].url]); dup.set(j, [...(dup.get(j) ?? []), ok[i].url]); }
  }
  return [...dup.entries()].map(([i, others]) => ({ url: ok[i].url, issue: { code: "near_duplicate", severity: "warning", detail: `like ${others.slice(0, 3).join(", ")}${others.length > 3 ? ` +${others.length - 3}` : ""}` } }));
}

// ───────── per page ─────────

export function techPageIssues(p: PageData & { depth?: number; hops?: number }): Issue[] {
  const out: Issue[] = [];
  if ((p.hops ?? 0) >= 2) out.push({ code: "redirect_chain", severity: "warning", detail: `${p.hops} hops` });
  if (p.status >= 300 || p.redirectTo) return out;
  if ((p.depth ?? 0) > 3) out.push({ code: "deep_page", severity: "notice", detail: `${p.depth} clicks` });
  if (p.mixedContent) out.push({ code: "mixed_content", severity: "warning", detail: `${p.mixedContent} resources` });
  if (p.schemaInvalid) out.push({ code: "schema_invalid", severity: "error", detail: `${p.schemaInvalid} script${p.schemaInvalid > 1 ? "s" : ""}` });
  const missing = (p.schemas ?? []).map(schemaMissing).filter(Boolean) as { type: string; missing: string[] }[];
  if (missing.length) out.push({ code: "schema_fields", severity: "warning", detail: missing.map((m) => `${m.type}: ${m.missing.join(", ")}`).join(" · ").slice(0, 300) });
  return out;
}

// ───────── links ─────────

/**
 * Broken and redirecting links, reported on the page that contains them.
 * `status` maps a crawled internal URL to its HTTP status and whether it redirected;
 * `external` maps checked outgoing URLs to their status (-1 = domain not found, 0 = no answer, not counted).
 */
export function linkIssues(pages: PageData[], status: Map<string, { status: number; redirect: boolean }>, external: Map<string, number>): { url: string; issue: Issue }[] {
  const out: { url: string; issue: Issue }[] = [];
  for (const p of pages) {
    if (p.status >= 300 || p.redirectTo) continue;
    const broken = p.links.filter((l) => { const s = status.get(norm(l)); return s && (s.status >= 400 || s.status === 0); });
    if (broken.length) out.push({ url: p.url, issue: { code: "broken_internal", severity: "error", detail: broken.slice(0, 3).map((l) => `${l} (${status.get(norm(l))!.status || "no answer"})`).join(", ") + (broken.length > 3 ? ` +${broken.length - 3}` : "") } });
    const redirects = p.links.filter((l) => status.get(norm(l))?.redirect);
    if (redirects.length) out.push({ url: p.url, issue: { code: "internal_redirect_link", severity: "notice", detail: `${redirects.length} link${redirects.length > 1 ? "s" : ""}, e.g. ${redirects[0]}` } });
    // Only real "gone" answers count for other sites: many block crawlers with 403/429/999.
    const ext = p.outLinks.filter((l) => { const s = external.get(l); return s != null && (s === 404 || s === 410 || s >= 500 || s === -1); });
    if (ext.length) out.push({ url: p.url, issue: { code: "broken_external", severity: "warning", detail: ext.slice(0, 3).map((l) => `${l} (${external.get(l) === -1 ? "domain not found" : external.get(l)})`).join(", ") + (ext.length > 3 ? ` +${ext.length - 3}` : "") } });
  }
  return out;
}

// ───────── sitemap coverage ─────────

export const indexable = (p: PageData) => p.status === 200 && !p.redirectTo && !/noindex/i.test(p.robots) && (!p.canonical || (() => { try { return norm(new URL(p.canonical, p.url).toString()) === norm(p.url); } catch { return true; } })());

export function sitemapIssues(sitemap: string[], pages: PageData[], inScope: (u: string) => boolean = () => true): { url: string; issue: Issue }[] {
  if (!sitemap.length) return [];
  const out: { url: string; issue: Issue }[] = [];
  const listed = new Set(sitemap.map(norm));
  const byUrl = new Map(pages.map((p) => [norm(p.url), p]));
  for (const u of sitemap) {
    const p = byUrl.get(norm(u));
    if (!p) continue;
    if (p.status >= 400 || p.status === 0) out.push({ url: u, issue: { code: "sitemap_broken", severity: "error", detail: String(p.status || "no answer") } });
    else if (p.redirectTo) out.push({ url: u, issue: { code: "sitemap_redirect", severity: "warning", detail: `→ ${p.redirectTo}` } });
    else if (/noindex/i.test(p.robots)) out.push({ url: u, issue: { code: "sitemap_noindex", severity: "warning" } });
  }
  for (const p of pages) if (indexable(p) && inScope(p.url) && !listed.has(norm(p.url))) out.push({ url: p.url, issue: { code: "not_in_sitemap", severity: "notice" } });
  return out;
}

// ───────── what changed since the last crawl ─────────

export function issueDiff(prev: { url: string; code: string }[], cur: { url: string; code: string }[]) {
  const k = (i: { url: string; code: string }) => `${i.code}|${norm(i.url)}`;
  const before = new Set(prev.map(k)), now = new Set(cur.map(k));
  return { added: cur.filter((i) => !before.has(k(i))), fixed: prev.filter((i) => !now.has(k(i))) };
}
