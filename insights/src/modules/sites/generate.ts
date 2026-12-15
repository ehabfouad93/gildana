import "server-only";
import { db } from "@/lib/db";
import { indexable } from "@/lib/seo-tech";
import { buildLlmsTxt, buildRobots, buildSitemap, faqJsonLd, organizationJsonLd, scriptTag, websiteJsonLd, type SiteFacts } from "@/lib/seo-generate";
import { inScope, siteStart } from "@/lib/site-origin";
import type { PageData } from "@/lib/seo";

/**
 * Builds the publishable files for a site from its latest crawl and GEO audit:
 * sitemap.xml, robots.txt, llms.txt and JSON-LD snippets.
 */

type Site = { id: string; name: string; domain: string; path: string; isDemo: boolean; company: { name: string } };
type GeoFacts = { pages?: { url: string; title: string; description?: string; faqs?: { q: string; a: string }[] }[]; phones?: string[]; emails?: string[]; social?: string[]; logo?: string; description?: string; title?: string };

export const GENERATED = { sitemap: "sitemap.xml", robots: "robots.txt", llms: "llms.txt", organization: "organization.jsonld.html", website: "website.jsonld.html", faq: "faq.jsonld.html" } as const;
export type GeneratedFile = keyof typeof GENERATED;

export async function generatorInputs(site: Site) {
  const crawl = await db.seoCrawl.findFirst({ where: { siteId: site.id, competitor: "", status: "done" }, orderBy: { createdAt: "desc" }, include: { pages: true } });
  const audit = await db.geoAudit.findFirst({ where: { siteId: site.id, status: "done" }, orderBy: { createdAt: "desc" } });
  const geo = (audit?.pages ?? {}) as GeoFacts;
  const { origin, start, path } = siteStart(site);
  const pages = (crawl?.pages ?? []).filter((p) => inScope(path, p.url));
  const asData = (p: (typeof pages)[number]) => ({ url: p.url, status: p.status, redirectTo: p.redirectTo, robots: p.robots, canonical: p.canonical }) as unknown as PageData;
  const facts: SiteFacts = {
    name: site.company.name || site.name, url: start.replace(/\/$/, "") || origin, description: geo.description ?? pages[0]?.description ?? "",
    logo: geo.logo, phones: geo.phones, emails: geo.emails, social: geo.social,
    pages: (pages.length ? pages.filter((p) => indexable(asData(p))).sort((a, b) => a.depth - b.depth) : (geo.pages ?? []).map((p) => ({ ...p, description: p.description ?? "" }))).map((p) => ({ url: p.url, title: p.title, description: p.description ?? "" })),
  };
  return { crawl, audit, geo, origin, path, pages, facts, indexablePages: pages.filter((p) => indexable(asData(p))) };
}

export function generate(file: GeneratedFile, x: Awaited<ReturnType<typeof generatorInputs>>, o: { aiSearch?: string; aiTraining?: string; disallow?: string; type?: string; page?: string } = {}): string {
  switch (file) {
    case "sitemap": return buildSitemap(x.indexablePages.map((p) => ({ url: p.url, lastmod: p.lastmod || x.crawl?.finishedAt?.toISOString(), depth: p.depth })));
    case "robots": return buildRobots({
      sitemapUrl: `${x.origin}${x.path}/sitemap.xml`, aiSearch: o.aiSearch === "block" ? "block" : "allow", aiTraining: o.aiTraining === "block" ? "block" : "allow",
      disallow: (o.disallow ?? "").split(/[\s,]+/).filter(Boolean),
    });
    case "llms": return buildLlmsTxt(x.facts);
    case "organization": return scriptTag(organizationJsonLd(x.facts, o.type || "Organization"));
    case "website": return scriptTag(websiteJsonLd(x.facts));
    case "faq": {
      const p = (x.geo.pages ?? []).find((pg) => pg.url === o.page) ?? (x.geo.pages ?? []).find((pg) => pg.faqs?.length);
      const j = p?.faqs ? faqJsonLd(p.faqs) : null;
      return j ? `<!-- for ${p!.url} -->\n${scriptTag(j)}` : "<!-- No question-and-answer sections found yet. Add question headings with answers under them, run the GEO audit, then generate again. -->";
    }
  }
}
