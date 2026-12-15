import { AI_BOTS } from "@/lib/geo";

/**
 * Ready-to-publish files built from a crawl: sitemap.xml, robots.txt,
 * llms.txt and JSON-LD (Organization, WebSite, FAQPage). Pure functions.
 */

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export type SitemapPage = { url: string; lastmod?: string; depth?: number };

/** A standard XML sitemap of the indexable pages (max 50,000), home first. */
export function buildSitemap(pages: SitemapPage[]): string {
  const seen = new Set<string>();
  const rows = [...pages].sort((a, b) => (a.depth ?? 9) - (b.depth ?? 9) || a.url.localeCompare(b.url)).filter((p) => !seen.has(p.url) && seen.add(p.url)).slice(0, 50_000);
  const day = (d?: string) => { if (!d) return ""; const t = new Date(d); return isNaN(+t) ? "" : t.toISOString().slice(0, 10); };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows
    .map((p) => `  <url>\n    <loc>${xml(p.url)}</loc>${day(p.lastmod) ? `\n    <lastmod>${day(p.lastmod)}</lastmod>` : ""}\n  </url>`).join("\n")}\n</urlset>\n`;
}

export type RobotsOptions = {
  sitemapUrl: string;
  /** AI assistants' search and user-requested browsing (ChatGPT search, Claude, Perplexity…): blocking removes the site from AI answers. */
  aiSearch: "allow" | "block";
  /** Model-training crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot…): a business choice. */
  aiTraining: "allow" | "block";
  /** Paths no crawler should fetch, e.g. /wp-admin/, /cart, /checkout. */
  disallow: string[];
};

export function buildRobots(o: RobotsOptions): string {
  const lines: string[] = ["User-agent: *"];
  const dis = o.disallow.map((d) => d.trim()).filter((d) => d.startsWith("/"));
  lines.push(...(dis.length ? dis.map((d) => `Disallow: ${d}`) : ["Disallow:"]));
  if (dis.some((d) => /wp-admin/.test(d))) lines.push("Allow: /wp-admin/admin-ajax.php");
  const search = AI_BOTS.filter((b) => /search|browsing/.test(b.purpose));
  const training = AI_BOTS.filter((b) => !/search|browsing/.test(b.purpose));
  const group = (bots: typeof AI_BOTS, allow: boolean, note: string) => {
    lines.push("", `# ${note}`);
    for (const b of bots) lines.push(`User-agent: ${b.agent}`);
    if (allow) lines.push(...(dis.length ? dis.map((d) => `Disallow: ${d}`) : []), "Allow: /");
    else lines.push("Disallow: /");
  };
  group(search, o.aiSearch === "allow", o.aiSearch === "allow" ? "AI assistants' search and browsing: allowed (needed to appear in AI answers)" : "AI assistants' search and browsing: blocked (the site will not be cited in AI answers)");
  group(training, o.aiTraining === "allow", o.aiTraining === "allow" ? "AI model training: allowed" : "AI model training: blocked");
  if (o.sitemapUrl) lines.push("", `Sitemap: ${o.sitemapUrl}`);
  return lines.join("\n") + "\n";
}

export type SiteFacts = {
  name: string; url: string; description: string; logo?: string; phones?: string[]; emails?: string[]; social?: string[];
  pages: { url: string; title: string; description: string }[];
};

/** /llms.txt (llmstxt.org format): who the business is, then its key pages. */
export function buildLlmsTxt(f: SiteFacts): string {
  const lines = [`# ${f.name}`, "", `> ${(f.description || `${f.name} — ${f.url}`).replace(/\s+/g, " ").trim()}`, ""];
  const contact = [...(f.phones ?? []).slice(0, 2), ...(f.emails ?? []).slice(0, 2)];
  if (contact.length) lines.push(`Contact: ${contact.join(" · ")}`, "");
  const keep = f.pages.filter((p) => p.title).slice(0, 40);
  if (keep.length) {
    lines.push("## Key pages", "");
    for (const p of keep) lines.push(`- [${p.title.replace(/[[\]]/g, "")}](${p.url})${p.description ? `: ${p.description.replace(/\s+/g, " ").trim()}` : ""}`);
    lines.push("");
  }
  if (f.social?.length) lines.push("## Elsewhere", "", ...f.social.map((s) => `- ${s}`), "");
  return lines.join("\n");
}

const ld = (o: Record<string, unknown>) => JSON.stringify({ "@context": "https://schema.org", ...o }, null, 2);
const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length)));

export function organizationJsonLd(f: SiteFacts, type = "Organization"): string {
  return ld(strip({ "@type": type, name: f.name, url: f.url, logo: f.logo, description: f.description, telephone: f.phones?.[0], email: f.emails?.[0], sameAs: f.social }));
}

export function websiteJsonLd(f: SiteFacts): string {
  return ld({ "@type": "WebSite", name: f.name, url: f.url });
}

/** FAQPage from the question headings on a page and the text under them. */
export function faqJsonLd(faqs: { q: string; a: string }[]): string | null {
  const items = faqs.filter((f) => f.q && f.a).slice(0, 20);
  if (!items.length) return null;
  return ld({ "@type": "FAQPage", mainEntity: items.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) });
}

/** Wraps JSON-LD in the script tag to paste into the page's <head>. */
export const scriptTag = (json: string) => `<script type="application/ld+json">\n${json}\n</script>`;
