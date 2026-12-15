import { describe, expect, it } from "vitest";
import { analyzeHtml } from "@/lib/seo";
import { hamming, hreflangIssues, issueDiff, linkIssues, nearDuplicates, schemaMissing, simhash, sitemapIssues, techPageIssues, validHreflang } from "@/lib/seo-tech";
import { buildLlmsTxt, buildRobots, buildSitemap, faqJsonLd, organizationJsonLd } from "@/lib/seo-generate";
import { inScope, normalisePath, parseSiteAddress, siteLabel, siteStart } from "@/lib/site-origin";
import { robotsAllows } from "@/lib/seo";

const page = (url: string, html: string, status = 200) => analyzeHtml(html, url, { status, ms: 100, bytes: html.length });
const words = (n: number, seed = "a") => Array.from({ length: n }, (_, i) => `${seed}${i % 37} word${i}`).join(" ");

describe("websites limited to a path", () => {
  it("parses domains and sections", () => {
    expect(parseSiteAddress("https://www.Example.com/Project-X/?utm=1")).toEqual({ domain: "example.com", path: "/Project-X" });
    expect(parseSiteAddress("example.com")).toEqual({ domain: "example.com", path: "" });
    expect(parseSiteAddress("example.com/")).toEqual({ domain: "example.com", path: "" });
    expect(parseSiteAddress("example.com/a//b/index.html")).toEqual({ domain: "example.com", path: "/a/b" });
    expect(parseSiteAddress("not a domain")).toBeNull();
    expect(normalisePath("projects/x/")).toBe("/projects/x");
    expect(siteLabel({ domain: "example.com", path: "/x" })).toBe("example.com/x");
  });
  it("keeps only pages inside the section", () => {
    expect(inScope("/project-x", "/project-x")).toBe(true);
    expect(inScope("/project-x", "/project-x/units?a=1")).toBe(true);
    expect(inScope("/project-x", "https://example.com/project-x/")).toBe(true);
    expect(inScope("/project-x", "/project-xyz")).toBe(false);
    expect(inScope("/project-x", "/")).toBe(false);
    expect(inScope("", "/anything")).toBe(true);
    expect(siteStart({ domain: "example.com", path: "/x", isDemo: false }).start).toBe("https://example.com/x/");
  });
});

describe("deeper technical checks", () => {
  it("structured data required fields", () => {
    expect(schemaMissing({ "@type": "Product", name: "A" })).toEqual({ type: "Product", missing: ["offers|review|aggregateRating"] });
    expect(schemaMissing({ "@type": "Organization", name: "A", url: "https://a" })).toBeNull();
    expect(schemaMissing({ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Q?" }] })?.missing).toEqual(["mainEntity[].name / acceptedAnswer"]);
    const p = page("https://a.test/", `<html><head><script type="application/ld+json">{bad json</script><script type="application/ld+json">{"@type":"Article","headline":"x"}</script></head><body><img src="http://cdn/x.png"></body></html>`);
    const codes = techPageIssues({ ...p, depth: 5 }).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["schema_invalid", "schema_fields", "mixed_content", "deep_page"]));
    expect(techPageIssues({ ...p, hops: 3, status: 301, redirectTo: "x" }).map((i) => i.code)).toEqual(["redirect_chain"]);
  });
  it("hreflang codes and return links", () => {
    expect(validHreflang("en")).toBe(true); expect(validHreflang("ar-EG")).toBe(true); expect(validHreflang("x-default")).toBe(true); expect(validHreflang("english")).toBe(false);
    const en = page("https://a.test/en", `<html><head><link rel="alternate" hreflang="en" href="https://a.test/en"><link rel="alternate" hreflang="ar" href="https://a.test/ar"><link rel="alternate" hreflang="eng" href="https://a.test/x"></head></html>`);
    const ar = page("https://a.test/ar", `<html><head><link rel="alternate" hreflang="ar" href="https://a.test/ar"></head></html>`);
    const codes = hreflangIssues([en, ar]).map((i) => `${i.url} ${i.issue.code}`);
    expect(codes).toEqual(expect.arrayContaining(["https://a.test/en hreflang_code", "https://a.test/en hreflang_return"]));
  });
  it("near-duplicates by simhash", () => {
    const base = words(400);
    expect(hamming(simhash(base), simhash(base + " extra"))).toBeLessThanOrEqual(3);
    expect(hamming(simhash(base), simhash(words(400, "zz")))).toBeGreaterThan(10);
    const a = page("https://a.test/1", `<body><p>${base}</p></body>`), b = page("https://a.test/2", `<body><p>${base} one more</p></body>`), c = page("https://a.test/3", `<body><p>${words(400, "q")}</p></body>`);
    expect(nearDuplicates([a, b, c]).map((d) => d.url).sort()).toEqual(["https://a.test/1", "https://a.test/2"]);
  });
  it("broken and redirecting links on the page that has them", () => {
    const home = page("https://a.test/", `<body><a href="/gone">x</a><a href="/old">y</a><a href="https://other.test/dead">z</a><a href="https://other.test/blocked">w</a></body>`);
    const status = new Map([["https://a.test/gone", { status: 404, redirect: false }], ["https://a.test/old", { status: 200, redirect: true }]]);
    const ext = new Map([["https://other.test/dead", 404], ["https://other.test/blocked", 403], ["https://other.test/slow", 0]]);
    const r = linkIssues([home], status, ext).map((i) => [i.issue.code, i.issue.detail]);
    expect(r.map((x) => x[0])).toEqual(["broken_internal", "internal_redirect_link", "broken_external"]);
    expect(r[2][1]).toContain("dead");
    expect(r[2][1]).not.toContain("blocked");
  });
  it("sitemap coverage", () => {
    const ok = page("https://a.test/a", "<body>x</body>"), missing = page("https://a.test/b", "<body>y</body>"), gone = page("https://a.test/c", "", 404), noindex = page("https://a.test/d", `<head><meta name="robots" content="noindex"></head>`);
    const codes = sitemapIssues(["https://a.test/a", "https://a.test/c", "https://a.test/d"], [ok, missing, gone, noindex]).map((i) => `${i.issue.code} ${i.url}`);
    expect(codes.sort()).toEqual(["not_in_sitemap https://a.test/b", "sitemap_broken https://a.test/c", "sitemap_noindex https://a.test/d"]);
    expect(sitemapIssues([], [ok])).toEqual([]);
  });
  it("what changed since the last crawl", () => {
    const d = issueDiff([{ url: "https://a/x", code: "no_h1" }, { url: "https://a/y", code: "thin" }], [{ url: "https://a/x/", code: "no_h1" }, { url: "https://a/z", code: "thin" }]);
    expect(d.added.map((i) => i.url)).toEqual(["https://a/z"]);
    expect(d.fixed.map((i) => i.url)).toEqual(["https://a/y"]);
  });
  it("page extras: outgoing links, FAQs, contacts", () => {
    const p = page("https://a.test/", `<body><main><p>Acme builds homes in New Cairo with long payment plans for families.</p><h2>What is the down payment?</h2><p>10% on signing.</p><h3>Why us</h3><p>Because.</p><a href="tel:+201001234567">call</a><a href="mailto:hi@acme.test">mail</a><a href="https://www.facebook.com/acme/">fb</a></main></body>`);
    expect(p.faqs).toEqual([{ q: "What is the down payment?", a: "10% on signing." }]);
    expect(p.phones).toContain("+201001234567");
    expect(p.emails).toEqual(["hi@acme.test"]);
    expect(p.social).toEqual(["https://www.facebook.com/acme"]);
    expect(p.outLinks).toEqual(["https://www.facebook.com/acme/"]);
    expect(p.leadWords).toBe(12);
  });
});

describe("generated files", () => {
  it("sitemap.xml", () => {
    const x = buildSitemap([{ url: "https://a.test/b?x=1&y=2", lastmod: "2026-12-01T10:00:00Z", depth: 1 }, { url: "https://a.test/", depth: 0 }, { url: "https://a.test/", depth: 0 }]);
    expect(x).toContain("<loc>https://a.test/</loc>");
    expect(x.indexOf("https://a.test/<")).toBeLessThan(x.indexOf("b?x"));
    expect(x).toContain("x=1&amp;y=2");
    expect(x).toContain("<lastmod>2026-12-01</lastmod>");
    expect(x.match(/<url>/g)).toHaveLength(2);
  });
  it("robots.txt keeps AI search open, can block training, and parses back", () => {
    const r = buildRobots({ sitemapUrl: "https://a.test/sitemap.xml", aiSearch: "allow", aiTraining: "block", disallow: ["/wp-admin/", "/cart"] });
    expect(r).toContain("Sitemap: https://a.test/sitemap.xml");
    expect(robotsAllows(r, "OAI-SearchBot", "/units")).toBe(true);
    expect(robotsAllows(r, "OAI-SearchBot", "/cart")).toBe(false);
    expect(robotsAllows(r, "GPTBot", "/units")).toBe(false);
    expect(robotsAllows(r, "Googlebot", "/units")).toBe(true);
    expect(robotsAllows(r, "Googlebot", "/wp-admin/x")).toBe(false);
  });
  it("llms.txt and JSON-LD", () => {
    const f = { name: "Acme", url: "https://a.test", description: "Homes in New Cairo.", phones: ["+20100"], social: ["https://facebook.com/acme"], pages: [{ url: "https://a.test/p", title: "Pricing", description: "Plans" }] };
    expect(buildLlmsTxt(f)).toMatch(/^# Acme\n\n> Homes in New Cairo\.\n/);
    expect(buildLlmsTxt(f)).toContain("- [Pricing](https://a.test/p): Plans");
    expect(JSON.parse(organizationJsonLd(f))).toMatchObject({ "@type": "Organization", name: "Acme", telephone: "+20100", sameAs: ["https://facebook.com/acme"] });
    expect(JSON.parse(faqJsonLd([{ q: "Q?", a: "A." }])!).mainEntity[0]).toEqual({ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } });
    expect(faqJsonLd([])).toBeNull();
  });
});

import { cannibalization, decaying, expectedCtr, lowCtr, questionQueries, strikingDistance } from "@/lib/seo-keywords";
describe("keyword opportunities", () => {
  const r = (query: string, page: string, impressions: number, clicks: number, position: number) => ({ query, page, impressions, clicks, ctr: (clicks / impressions) * 100, position });
  it("expected CTR falls with position", () => {
    expect(expectedCtr(1)).toBeGreaterThan(expectedCtr(3));
    expect(expectedCtr(3.5)).toBeLessThan(expectedCtr(3));
    expect(expectedCtr(15)).toBeLessThan(expectedCtr(10));
    expect(expectedCtr(40)).toBe(0.5);
  });
  it("striking distance: positions 4–20 with demand, biggest gain first", () => {
    const s = strikingDistance([r("a", "/a", 1000, 20, 6), r("b", "/b", 5000, 50, 12), r("top", "/t", 9000, 2000, 1.2), r("tiny", "/x", 10, 0, 8)]);
    expect(s.map((x) => x.query)).toEqual(["b", "a"]);
    expect(s[0].gain).toBe(Math.round((5000 * (expectedCtr(3) - 1)) / 100));
  });
  it("low CTR for the position", () => {
    expect(lowCtr([r("weak", "/w", 2000, 20, 2), r("fine", "/f", 2000, 300, 2)]).map((x) => x.query)).toEqual(["weak"]);
  });
  it("cannibalisation needs 2+ pages with a real share", () => {
    const c = cannibalization([r("q", "/a", 300, 5, 8), r("q", "/b", 200, 2, 11), r("q", "/c", 5, 0, 40), r("solo", "/a", 500, 9, 4)]);
    expect(c).toHaveLength(1);
    expect(c[0].pages.map((p) => p.page)).toEqual(["/a", "/b"]);
  });
  it("decaying pages", () => {
    const d = decaying([{ key: "/a", clicks: 40 }, { key: "/b", clicks: 95 }], [{ key: "/a", clicks: 100 }, { key: "/b", clicks: 100 }, { key: "/gone", clicks: 30 }, { key: "/small", clicks: 3 }]);
    expect(d.map((x) => [x.page, x.change])).toEqual([["/a", -60], ["/gone", -100]]);
  });
  it("question-style queries", () => {
    expect(questionQueries([{ query: "porto sokhna", impressions: 9 }, { query: "how much is porto sokhna", impressions: 5 }, { query: "كم سعر شقة في العاصمة", impressions: 3 }]).map((x) => x.query)).toEqual(["how much is porto sokhna", "كم سعر شقة في العاصمة"]);
  });
});
