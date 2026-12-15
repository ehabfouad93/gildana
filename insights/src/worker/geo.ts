import { chromium } from "playwright-core";
import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { enabledEngines } from "@/lib/ai-engines";
import { askClaude, claudeEnabled } from "@/lib/claude";
import { fetchPage, fetchText } from "@/lib/fetch-page";
import { geoChecks, geoScore, pageGeo, readAnswer } from "@/lib/geo";
import { analyzeHtml, type PageData } from "@/lib/seo";
import { inScope, siteStart } from "@/lib/site-origin";

/** GEO audit: the start page plus up to 30 linked pages (inside the site's section), the access files, an optional rendered-vs-raw check and a Claude review. */
export async function runGeoAudit(auditId: string) {
  const audit = await db.geoAudit.findUniqueOrThrow({ where: { id: auditId }, include: { site: { include: { company: true } } } });
  const site = audit.site;
  const { origin, start, path } = siteStart(site);

  const [robots, llms, sitemap] = await Promise.all([fetchText(`${origin}/robots.txt`), fetchText(`${origin}/llms.txt`), fetchText(`${origin}/sitemap.xml`)]);
  const first = await fetchPage(start);
  const home = analyzeHtml(first.html, first.finalUrl, { status: first.status, redirectTo: first.redirectTo, ms: first.ms, bytes: first.bytes });
  const pages: PageData[] = [home];
  // Pages from the sitemap and the start page's links, inside the section.
  const fromSitemap = sitemap.status === 200 ? [...sitemap.text.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]).filter((u) => !/\.xml$/i.test(u)) : [];
  const candidates = [...new Set([...home.links, ...fromSitemap].map((l) => l.replace(/#.*$/, "")))]
    .filter((l) => l.startsWith(origin) && inScope(path, l) && l.replace(/\/$/, "") !== start.replace(/\/$/, "") && !/\.(pdf|jpe?g|png|webp|zip)$/i.test(l));
  for (const link of candidates.slice(0, 30)) {
    const r = await fetchPage(link);
    if (r.status && /html/.test(r.ctype)) pages.push(analyzeHtml(r.html, r.finalUrl, { status: r.status, redirectTo: r.redirectTo, ms: r.ms, bytes: r.bytes }));
  }

  const checks = geoChecks({
    pages, robotsTxt: robots.status === 200 ? robots.text : "", llmsTxt: llms, sitemapOk: sitemap.status === 200 && sitemap.text.includes("<loc>"),
    brand: site.company.name.split(/\s+/)[0] ?? site.name, renderedWords: await renderedWordCount(start),
  });

  let aiReview = "";
  if (claudeEnabled()) {
    const sample = pages.slice(0, 6).map((p) => `URL: ${p.url}\nTitle: ${p.title}\nH1: ${p.h1}\nDescription: ${p.description}\nSchema: ${p.schemaTypes.join(", ") || "none"}\nText: ${p.text.slice(0, 2500)}`).join("\n\n---\n\n");
    const failing = checks.filter((c) => c.status !== "pass").map((c) => `- ${c.label}: ${c.detail}`).join("\n");
    try {
      const r = await askClaude({
        system: "You are a generative-engine-optimisation (GEO) consultant. You review websites for how well AI assistants can understand, trust and cite them. Be specific to the pages you are given; quote them. Write for a marketing manager.",
        prompt: `Company: ${site.company.name}${site.company.industry ? ` (${site.company.industry})` : ""}\nSite: ${origin}\n\nAutomated checks that did not pass:\n${failing || "(none)"}\n\nPage content:\n${sample}\n\nWrite a GEO review in markdown with these sections:\n1. **How an AI assistant would describe this business today** (2–3 sentences, from the content alone)\n2. **Questions this site can already answer well** (bullets)\n3. **High-intent questions it cannot answer yet** (5–8 questions buyers ask assistants, with the page that should answer each)\n4. **Top 5 fixes, in priority order** (each: what to change, on which page, and why it helps AI citation)\n5. **Suggested llms.txt** (a short draft)`,
        effort: "medium",
      });
      aiReview = r.refused ? "" : r.text;
    } catch (e) {
      aiReview = `_AI review unavailable: ${(e as Error).message}_`;
    }
  }

  // Questions buyers would ask an assistant, to track on the visibility panel.
  let suggestedQuestions: string[] = [];
  if (claudeEnabled()) {
    try {
      const r = await askClaude({
        system: "You plan AI-search (GEO) tracking for businesses. Answer with a JSON array of strings only.",
        prompt: `Business: ${site.company.name}${site.company.industry ? ` (${site.company.industry})` : ""}\nSite: ${origin}${path}\nWhat the site says:\n${pages.slice(0, 5).map((p) => `${p.title} — ${p.description}\n${p.text.slice(0, 800)}`).join("\n---\n")}\n\nList 10 questions a potential customer would type into ChatGPT, Perplexity or Gemini when choosing a provider like this one — category and comparison questions ("best … in …", "… vs …", "how much does … cost in …"), not questions that name this brand. Use the language and the city/market of the site.`,
        effort: "low", maxTokens: 2000,
      });
      const m = r.text.match(/\[[\s\S]*\]/);
      if (m) suggestedQuestions = (JSON.parse(m[0]) as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 12);
    } catch { /* optional */ }
  }

  // Per-page readiness and the facts the "ready-to-paste fixes" are built from.
  const ok = pages.filter((p) => p.status < 300 && !p.redirectTo);
  const uniq = <T,>(xs: T[][]) => [...new Set(xs.flat())];
  const facts = {
    pages: ok.map((p) => ({ ...pageGeo(p), description: p.description, faqs: p.faqs.slice(0, 10) })),
    phones: uniq(ok.map((p) => p.phones)).slice(0, 3), emails: uniq(ok.map((p) => p.emails)).slice(0, 3), social: uniq(ok.map((p) => p.social)).slice(0, 8),
    logo: home.ogImage || home.icon, description: home.description || home.ogDescription, title: home.title,
    hasLlmsTxt: llms.status === 200, suggestedQuestions,
  };
  await db.geoAudit.update({ where: { id: auditId }, data: { status: "done", finishedAt: new Date(), score: geoScore(checks), checks, aiReview, pages: facts as unknown as Prisma.InputJsonValue } });
}

/** Word count after JavaScript runs, when a headless browser is available; null otherwise. */
async function renderedWordCount(url: string): Promise<number | null> {
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox"] });
    const page = await browser.newPage();
    await page.route("**/t.js*", (r) => r.abort());
    await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
    const text: string = await page.evaluate(() => document.body.innerText);
    return text.split(/\s+/).filter(Boolean).length;
  } catch {
    return null;
  } finally {
    await browser?.close();
  }
}

/** Asks every connected AI assistant each tracked question and records whether the brand shows up. */
export async function runVisibility(promptId: string) {
  const p = await db.aiPrompt.findUniqueOrThrow({ where: { id: promptId }, include: { site: true } });
  const system = "Answer the user's question the way you normally would for a consumer. When the question asks for options, providers or recommendations, name specific companies or brands in a numbered list.";
  const domain = p.site.isDemo ? "" : p.site.domain;
  for (const e of enabledEngines()) {
    try {
      const r = await e.ask(system, p.prompt);
      const read = readAnswer(r.text, p.brand, domain, r.sources);
      const hosts = [...new Set(r.sources.map((u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter(Boolean))];
      await db.aiVisibility.create({
        data: { promptId, engine: e.label, mentioned: read.mentioned, position: read.position, cited: read.cited, competitors: read.competitors.join(", "), sources: hosts.slice(0, 20).join(", "), answer: (r.text || "(empty answer)").slice(0, 8000) },
      });
    } catch (err) {
      console.error(`[visibility] ${e.label}:`, (err as Error).message);
    }
  }
}
