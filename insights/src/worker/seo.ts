import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { fetchPage, fetchText, linkStatus } from "@/lib/fetch-page";
import { geoChecks, geoScore } from "@/lib/geo";
import { analyzeHtml, pageIssues, robotsAllows, seoScore, siteIssues, type Issue, type PageData } from "@/lib/seo";
import { hreflangIssues, indexable, linkIssues, nearDuplicates, sitemapIssues, techPageIssues } from "@/lib/seo-tech";
import { inScope, parseSiteAddress, siteStart } from "@/lib/site-origin";
import { setting } from "@/lib/settings";

const SKIP = /\.(jpg|jpeg|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js|ico|woff2?|xml|json)(\?|$)/i;
const norm = (u: string) => u.replace(/#.*$/, "").replace(/\/$/, "");

export type CrawledPage = PageData & { depth: number; hops: number; lastmod: string };

/**
 * Breadth-first crawl of a site (or one section of it), bounded by maxPages
 * and robots.txt. Used for the site itself and for competitors.
 */
export async function crawlSite(o: { origin: string; start: string; path: string; maxPages: number; onProgress?: (n: number) => Promise<unknown> }) {
  const { origin, start, path } = o;
  const host = new URL(origin).host;
  const robots = await fetchText(`${origin}/robots.txt`);
  const robotsTxt = robots.status === 200 ? robots.text : "";
  const sitemapUrls = [...robotsTxt.matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  const sitemap = await fetchText(sitemapUrls[0] ?? `${origin}/sitemap.xml`);
  let sitemapLocs = sitemap.status === 200 ? [...sitemap.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]) : [];
  // A sitemap index: read the child sitemaps (a few) for the page list.
  if (sitemapLocs.length && sitemapLocs.every((u) => /\.xml(\.gz)?(\?|$)/i.test(u))) {
    const children = await Promise.all(sitemapLocs.slice(0, 5).map((u) => fetchText(u)));
    sitemapLocs = children.flatMap((c) => (c.status === 200 ? [...c.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]) : []));
  }
  sitemapLocs = sitemapLocs.filter((u) => !/\.xml$/i.test(u) && inScope(path, u));

  const queue: { url: string; depth: number }[] = [{ url: start, depth: 0 }, ...sitemapLocs.slice(0, 100).map((url) => ({ url, depth: 1 }))];
  const seen = new Set(queue.map((q) => norm(q.url)));
  const pages: CrawledPage[] = [];
  const blocked: string[] = [];

  while (queue.length && pages.length < o.maxPages) {
    const batch = queue.splice(0, 4);
    const results = await Promise.all(batch.map(async ({ url, depth }) => {
      const p = new URL(url).pathname;
      if (robotsTxt && !robotsAllows(robotsTxt, "GildanaInsightsBot", p)) { blocked.push(url); return null; }
      const r = await fetchPage(url);
      const data = analyzeHtml(r.html, r.finalUrl, { status: r.status, redirectTo: r.redirectTo, ms: r.ms, bytes: r.bytes });
      const lm = r.headers.get("last-modified");
      return { ...data, url, depth, hops: r.hops ?? 0, lastmod: data.dateModified || (lm ? new Date(lm).toISOString() : "") };
    }));
    for (const p of results) {
      if (!p) continue;
      pages.push(p);
      for (const l of p.links) {
        const u = new URL(l);
        const key = norm(l);
        if (u.host !== host || SKIP.test(u.pathname) || !inScope(path, l) || seen.has(key) || seen.size > o.maxPages * 4) continue;
        seen.add(key);
        queue.push({ url: l, depth: p.depth + 1 });
      }
    }
    await o.onProgress?.(pages.length);
  }
  return { pages, robots, robotsTxt, sitemap, sitemapLocs, blocked };
}

/** Checks the outgoing links of a crawl (each URL once, capped), a few at a time. */
async function checkExternal(pages: PageData[], cap = 150): Promise<Map<string, number>> {
  const urls = [...new Set(pages.flatMap((p) => p.outLinks))].slice(0, cap);
  const out = new Map<string, number>();
  for (let i = 0; i < urls.length; i += 8) {
    const batch = urls.slice(i, i + 8);
    const res = await Promise.all(batch.map((u) => linkStatus(u).catch(() => 0)));
    batch.forEach((u, k) => out.set(u, res[k]));
  }
  return out;
}

export async function runCrawl(crawlId: string) {
  const crawl = await db.seoCrawl.findUniqueOrThrow({ where: { id: crawlId }, include: { site: true } });
  const competitor = crawl.competitor ? parseSiteAddress(crawl.competitor) : null;
  if (crawl.competitor && !competitor) throw new Error(`Not a valid address: ${crawl.competitor}`);
  const { origin, start, path } = competitor
    ? siteStart({ domain: competitor.domain, path: competitor.path, isDemo: false })
    : siteStart(crawl.site);

  const c = await crawlSite({ origin, start, path, maxPages: crawl.maxPages, onProgress: (n) => db.seoCrawl.update({ where: { id: crawlId }, data: { pagesDone: n } }) });
  const { pages } = c;

  // Every crawled internal URL's status, for the broken-link check.
  const status = new Map(pages.map((p) => [norm(p.url), { status: p.status, redirect: !!p.redirectTo }]));
  const external = competitor ? new Map<string, number>() : await checkExternal(pages);

  const issues: { url: string; issue: Issue }[] = [
    ...pages.flatMap((p) => [...pageIssues(p), ...techPageIssues(p)].map((issue) => ({ url: p.url, issue }))),
    ...siteIssues(pages), ...linkIssues(pages, status, external), ...sitemapIssues(c.sitemapLocs, pages, (u) => inScope(path, u)),
    ...hreflangIssues(pages), ...nearDuplicates(pages),
  ];
  const vitals = await pageSpeed(start);
  // The GEO checks on the same pages, so competitors can be compared on AI readiness too.
  const llms = await fetchText(`${origin}/llms.txt`);
  const ok = pages.filter((p) => p.status < 300 && !p.redirectTo);
  const geo = geoScore(geoChecks({ pages, robotsTxt: c.robotsTxt, llmsTxt: llms, sitemapOk: c.sitemap.status === 200, brand: competitor ? competitor.domain.split(".")[0] : crawl.site.name }));
  const types = new Map<string, number>();
  for (const p of ok) for (const t of new Set(p.schemaTypes)) types.set(t, (types.get(t) ?? 0) + 1);
  const sev = (s: string) => issues.filter((i) => i.issue.severity === s).length;

  await db.$transaction([
    db.seoPage.deleteMany({ where: { crawlId } }),
    db.seoPage.createMany({ data: pages.map((p) => ({
      crawlId, url: p.url, status: p.status, redirectTo: p.redirectTo, ms: p.ms, bytes: p.bytes, title: p.title.slice(0, 500), description: p.description.slice(0, 1000),
      h1: p.h1.slice(0, 500), h1Count: p.h1Count, canonical: p.canonical, robots: p.robots, lang: p.lang, wordCount: p.wordCount, internalLinks: p.internalLinks,
      externalLinks: p.externalLinks, images: p.images, imagesNoAlt: p.imagesNoAlt, schemaTypes: p.schemaTypes.join(", "), hreflang: p.hreflang.join(", "), ogTitle: p.ogTitle, depth: p.depth,
      lastmod: p.lastmod,
    })) }),
    db.seoIssue.createMany({ data: issues.map(({ url, issue }) => ({ crawlId, url, code: issue.code, severity: issue.severity, detail: (issue.detail ?? "").slice(0, 1000) })) }),
    db.seoCrawl.update({
      where: { id: crawlId },
      data: {
        status: "done", finishedAt: new Date(), pagesDone: pages.length, score: seoScore(pages.length, issues.map((i) => i.issue)),
        summary: {
          https: origin.startsWith("https://"), robotsTxt: c.robots.status === 200, sitemap: c.sitemap.status === 200, sitemapUrls: c.sitemapLocs.length,
          blockedByRobots: c.blocked.length, avgMs: pages.length ? Math.round(pages.reduce((a, p) => a + p.ms, 0) / pages.length) : 0,
          vitals: vitals ?? null, llmsTxt: llms.status === 200, geoScore: geo,
          indexable: pages.filter(indexable).length, avgWords: ok.length ? Math.round(ok.reduce((a, p) => a + p.wordCount, 0) / ok.length) : 0,
          withSchema: ok.filter((p) => p.schemaTypes.length).length, schemaTypes: Object.fromEntries([...types.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)),
          faqPages: ok.filter((p) => p.faqs.length).length, externalChecked: external.size,
          errors: sev("error"), warnings: sev("warning"), notices: sev("notice"),
        } as Prisma.InputJsonValue,
      },
    }),
  ]);
}

/** Core Web Vitals and Lighthouse scores from the PageSpeed Insights API (mobile). Optional PAGESPEED_API_KEY raises the quota. */
async function pageSpeed(url: string) {
  if (/localhost|127\.0\.0\.1/.test(url)) return null; // PSI cannot reach local addresses
  try {
    const u = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
    u.searchParams.set("url", url);
    u.searchParams.set("strategy", "mobile");
    for (const c of ["performance", "seo", "accessibility", "best-practices"]) u.searchParams.append("category", c);
    if (setting("PAGESPEED_API_KEY")) u.searchParams.set("key", setting("PAGESPEED_API_KEY"));
    const r = await fetch(u, { signal: AbortSignal.timeout(90_000) });
    if (!r.ok) return null;
    const j: any = await r.json();
    const audits = j.lighthouseResult?.audits ?? {};
    const cats = j.lighthouseResult?.categories ?? {};
    const field = j.loadingExperience?.metrics ?? {};
    return {
      performance: Math.round((cats.performance?.score ?? 0) * 100), seo: Math.round((cats.seo?.score ?? 0) * 100),
      accessibility: Math.round((cats.accessibility?.score ?? 0) * 100), bestPractices: Math.round((cats["best-practices"]?.score ?? 0) * 100),
      lcp: audits["largest-contentful-paint"]?.displayValue ?? "", cls: audits["cumulative-layout-shift"]?.displayValue ?? "", tbt: audits["total-blocking-time"]?.displayValue ?? "",
      fieldLcpMs: field.LARGEST_CONTENTFUL_PAINT_MS?.percentile ?? null, fieldInpMs: field.INTERACTION_TO_NEXT_PAINT?.percentile ?? null, fieldCls: field.CUMULATIVE_LAYOUT_SHIFT_SCORE?.percentile ?? null,
    };
  } catch {
    return null;
  }
}
