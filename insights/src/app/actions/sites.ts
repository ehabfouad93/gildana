"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { randomToken } from "@/lib/crypto";
import { generateDemoTraffic } from "@/lib/demo-traffic";
import { parseSiteAddress, siteLabel } from "@/lib/site-origin";
import { purge } from "@/lib/events/store";
import { canEdit, canSeeCompany, companyIdWhere, requireModule, type Viewer } from "@/lib/tenancy";

async function editor() {
  const v = await requireModule("sites");
  if (!canEdit(v)) throw new Error("Read-only user");
  return v;
}

async function ownSite(v: Viewer & { clientId: string }, siteId: string) {
  const s = await db.site.findFirst({ where: { id: siteId, company: { clientId: v.clientId }, ...companyIdWhere(v) } });
  if (!s) throw new Error("Site not found");
  return s;
}

/** "example.com" or "example.com/project-x" → { domain, path }. */
function address(v: FormDataEntryValue | null) {
  const a = parseSiteAddress(String(v ?? ""));
  if (!a) throw new Error("Enter a domain like example.com, or a section of one like example.com/project-x");
  return a;
}

export async function createSiteAction(form: FormData) {
  const v = await editor();
  const companyId = String(form.get("companyId"));
  if (!canSeeCompany(v, companyId)) throw new Error("Company not found");
  if (!(await db.company.findFirst({ where: { id: companyId, clientId: v.clientId } }))) throw new Error("Company not found");
  const a = address(form.get("domain"));
  const site = await db.site.create({ data: { companyId, ...a, name: String(form.get("name") || siteLabel(a)).slice(0, 120), trackingKey: randomToken(15) } });
  redirect(`/sites/${site.id}`);
}

export async function updateSiteAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  await db.site.update({
    where: { id: s.id },
    data: {
      name: String(form.get("name") || s.name).slice(0, 120), ...address(form.get("domain") || siteLabel(s)),
      replay: form.get("replay") === "on", replayRate: Math.min(100, Math.max(1, Number(form.get("replayRate")) || 20)),
    },
  });
  revalidatePath(`/sites/${s.id}`);
}

export async function deleteSiteAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  await purge(s.id); // ClickHouse rows don't cascade with the site
  await db.site.delete({ where: { id: s.id } });
  redirect("/sites");
}

export async function addGoalAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  const g = z.object({ name: z.string().trim().min(1).max(100), kind: z.enum(["path", "event"]), match: z.string().trim().min(1).max(300) }).parse({ name: form.get("name"), kind: form.get("kind"), match: form.get("match") });
  await db.goal.create({ data: { siteId: s.id, ...g } });
  revalidatePath(`/sites/${s.id}`);
}

export async function deleteGoalAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  await db.goal.deleteMany({ where: { id: String(form.get("id")), siteId: s.id } });
  revalidatePath(`/sites/${s.id}`);
}

export async function demoTrafficAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  if (!s.isDemo) throw new Error("Only demo sites can be filled with generated traffic");
  await generateDemoTraffic(s.id, 30);
  revalidatePath(`/sites/${s.id}`);
}

export async function startCrawlAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  if (!(await db.seoCrawl.count({ where: { siteId: s.id, competitor: "", status: { in: ["queued", "running"] } } }))) {
    await db.seoCrawl.create({ data: { siteId: s.id, maxPages: Math.min(2000, Math.max(10, Number(form.get("maxPages")) || 200)) } });
  }
  revalidatePath(`/sites/${s.id}/seo`);
}

export async function startGeoAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  if (!(await db.geoAudit.count({ where: { siteId: s.id, status: { in: ["queued", "running"] } } }))) await db.geoAudit.create({ data: { siteId: s.id } });
  revalidatePath(`/sites/${s.id}/geo`);
}

export async function addPromptAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  const d = z.object({ prompt: z.string().trim().min(5).max(500), brand: z.string().trim().min(1).max(100) }).parse({ prompt: form.get("prompt"), brand: form.get("brand") });
  await db.aiPrompt.create({ data: { siteId: s.id, ...d } });
  revalidatePath(`/sites/${s.id}/geo`);
}

export async function deletePromptAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  await db.aiPrompt.deleteMany({ where: { id: String(form.get("id")), siteId: s.id } });
  revalidatePath(`/sites/${s.id}/geo`);
}

export async function checkPromptsAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  const { enabledEngines } = await import("@/lib/ai-engines");
  if (!enabledEngines().length) throw new Error("Add an AI key (Claude, OpenAI, Perplexity or Gemini) in Admin → Platforms to run AI visibility checks");
  const { runVisibility } = await import("@/worker/geo");
  for (const p of await db.aiPrompt.findMany({ where: { siteId: s.id } })) await runVisibility(p.id);
  revalidatePath(`/sites/${s.id}/geo`);
}

export async function disconnectGscAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  await db.site.update({ where: { id: s.id }, data: { gscProperty: "", gscRefreshEnc: null } });
  revalidatePath(`/sites/${s.id}/seo`);
}

export async function seoSettingsAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  const competitors = String(form.get("competitors") ?? "").split(/[\n,]+/).map((x) => parseSiteAddress(x)).filter(Boolean).map((a) => siteLabel(a!))
    .filter((c) => c !== siteLabel(s)).slice(0, 3);
  await db.site.update({ where: { id: s.id }, data: { autoCrawl: form.get("autoCrawl") === "on", competitors } });
  revalidatePath(`/sites/${s.id}/seo`);
}

/** Crawls the competitors now (40 pages each) for the comparison tab. */
export async function crawlCompetitorsAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("id")));
  for (const comp of s.competitors) {
    if (await db.seoCrawl.count({ where: { siteId: s.id, competitor: comp, status: { in: ["queued", "running"] } } })) continue;
    await db.seoCrawl.create({ data: { siteId: s.id, competitor: comp, maxPages: 40 } });
  }
  revalidatePath(`/sites/${s.id}/seo`);
}

// ───────── AI help ─────────

/** Pulls the JSON object out of a model answer (with or without a ```json fence). */
function jsonFrom(text: string): Record<string, unknown> | null {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/) ?? text.match(/(\{[\s\S]*\})/);
  try { return JSON.parse(m ? m[1] : text); } catch { return null; }
}

async function askAnyAi(system: string, prompt: string): Promise<Record<string, unknown>> {
  const { askClaude, claudeEnabled } = await import("@/lib/claude");
  const { askOpenAI, openaiEnabled } = await import("@/lib/openai");
  if (claudeEnabled()) {
    const r = await askClaude({ system, prompt, effort: "medium", maxTokens: 6000 });
    if (r.refused) throw new Error("The AI declined this request.");
    const j = jsonFrom(r.text);
    if (j) return j;
    throw new Error("The AI answer wasn't in the expected format — try again.");
  }
  if (openaiEnabled()) {
    const j = jsonFrom(await askOpenAI({ system, prompt }));
    if (j) return j;
    throw new Error("The AI answer wasn't in the expected format — try again.");
  }
  throw new Error("No AI is connected — add a Claude or OpenAI key in Admin → Platforms.");
}

/**
 * Suggested title, meta description, H1, opening paragraph and FAQ for one
 * crawled page, written from the live page content and its issues.
 */
export async function suggestPageFixAction(form: FormData) {
  const v = await editor();
  const page = await db.seoPage.findUnique({ where: { id: String(form.get("pageId")) }, include: { crawl: true } });
  if (!page) throw new Error("Page not found");
  const s = await ownSite(v, page.crawl.siteId);
  const { fetchPage } = await import("@/lib/fetch-page");
  const { analyzeHtml } = await import("@/lib/seo");
  const r = await fetchPage(page.url);
  const d = analyzeHtml(r.html, r.finalUrl, { status: r.status, redirectTo: r.redirectTo, ms: r.ms, bytes: r.bytes });
  const issues = await db.seoIssue.findMany({ where: { crawlId: page.crawlId, url: page.url }, select: { code: true, detail: true } });
  const company = await db.company.findUnique({ where: { id: s.companyId }, select: { name: true, industry: true } });
  const out = await askAnyAi(
    "You are a senior SEO and GEO copywriter. You rewrite on-page elements so the page ranks in Google and gets quoted by AI assistants. Stay strictly factual to the page content — never invent prices, numbers or claims that aren't on the page. Write in the page's own language. Answer with one JSON object only.",
    `Business: ${company?.name ?? s.name}${company?.industry ? ` (${company.industry})` : ""}\nURL: ${page.url}\nLanguage: ${d.lang || "unknown"}\nCurrent title (${d.title.length} chars): ${d.title}\nCurrent meta description (${d.description.length} chars): ${d.description}\nCurrent H1: ${d.h1}\nIssues found: ${issues.map((i) => `${i.code}${i.detail ? ` (${i.detail})` : ""}`).join("; ") || "none"}\nExisting question headings: ${d.faqs.map((f) => f.q).join(" | ") || "none"}\n\nPage text:\n${d.text.slice(0, 6000)}\n\nReturn JSON: {"title": "50–60 characters, main keyword first, brand at the end", "description": "140–155 characters, specific, with a reason to click", "h1": "one clear H1", "intro": "a 2–3 sentence direct answer to open the page with (what, for whom, where, key fact)", "faqs": [{"q": "a question buyers ask", "a": "a 1–3 sentence answer using only facts on the page"}] (3–5 items; skip questions the page can't answer), "keywords": ["3–6 search phrases this page should target"], "notes": ["up to 4 other concrete changes for this page"]}`,
  );
  await db.seoPage.update({ where: { id: page.id }, data: { aiSuggestion: { ...out, at: new Date().toISOString() } as never } });
  revalidatePath(`/sites/${s.id}/seo`);
  redirect(`/sites/${s.id}/seo?tab=pages&open=${page.id}`);
}

/** Asks each connected AI engine a tiny question and reports what came back (to check keys and API formats). */
export type EngineTest = { ok: boolean; results: { engine: string; ok: boolean; detail: string }[] };
export async function testEnginesAction(_: EngineTest | null, form: FormData): Promise<EngineTest> {
  const v = await editor();
  await ownSite(v, String(form.get("siteId")));
  const { enabledEngines } = await import("@/lib/ai-engines");
  const engines = enabledEngines();
  if (!engines.length) return { ok: false, results: [{ engine: "—", ok: false, detail: "No AI engine has a key yet (Admin → Platforms)." }] };
  const results = await Promise.all(engines.map(async (e) => {
    try {
      const r = await e.ask("Answer briefly.", "Name three well-known real estate developers in Egypt, as a numbered list, and cite a source.");
      return { engine: e.label, ok: !!r.text, detail: r.text ? `${r.text.split(/\s+/).length} words · ${r.sources.length} sources${r.sources[0] ? ` (e.g. ${r.sources[0]})` : ""}` : "Empty answer — the response format may have changed." };
    } catch (err) {
      return { engine: e.label, ok: false, detail: (err as Error).message.slice(0, 300) };
    }
  }));
  return { ok: results.every((r) => r.ok), results };
}

export async function trackSuggestedAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  const prompt = String(form.get("prompt") ?? "").trim().slice(0, 500);
  const brand = String(form.get("brand") ?? "").trim().slice(0, 100) || s.name;
  if (prompt.length >= 5 && !(await db.aiPrompt.findFirst({ where: { siteId: s.id, prompt } }))) await db.aiPrompt.create({ data: { siteId: s.id, prompt, brand } });
  revalidatePath(`/sites/${s.id}/geo`);
}

export async function clearBotHitsAction(form: FormData) {
  const v = await editor();
  const s = await ownSite(v, String(form.get("siteId")));
  await db.aiBotHit.deleteMany({ where: { siteId: s.id } });
  revalidatePath(`/sites/${s.id}/geo`);
}
