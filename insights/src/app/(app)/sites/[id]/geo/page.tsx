import Link from "next/link";
import { notFound } from "next/navigation";
import { addPromptAction, checkPromptsAction, clearBotHitsAction, deletePromptAction, startGeoAction, trackSuggestedAction } from "@/app/actions/sites";
import { Chart } from "@/components/chart";
import { barOption, lineOption } from "@/components/charts";
import { CopyButton } from "@/components/copy";
import { BotLogUpload, TestEngines } from "@/components/geo-forms";
import { Markdown } from "@/components/markdown";
import { SiteNav } from "@/components/site-nav";
import { DataTable } from "@/components/table";
import { ENGINES } from "@/lib/ai-engines";
import { LOG_BOTS } from "@/lib/bot-log";
import { claudeEnabled } from "@/lib/claude";
import { db } from "@/lib/db";
import { lastNDays } from "@/lib/dates";
import { shareOfVoice, type GeoCheck, type PageGeo } from "@/lib/geo";
import { gscQuery } from "@/lib/gsc";
import { pageContext, qs, type SP } from "@/lib/page";
import { questionQueries } from "@/lib/seo-keywords";
import { siteLabel } from "@/lib/site-origin";
import { canEdit, visibleCompanies } from "@/lib/tenancy";
import { siteForClient, webBy } from "@/lib/web";
import { generate, generatorInputs } from "@/modules/sites/generate";

export const metadata = { title: "GEO · AI search" };
export const dynamic = "force-dynamic";

const ICON = { pass: "✓", warn: "!", fail: "✗" } as const;
const TONE = { pass: "text-good", warn: "text-amber-600", fail: "text-bad" } as const;
const TABS = { audit: "Audit & review", pages: "Pages", fixes: "Ready-to-paste fixes", visibility: "AI visibility", bots: "AI bot visits" } as const;
type Facts = { pages?: (PageGeo & { description?: string; faqs?: { q: string; a: string }[] })[]; suggestedQuestions?: string[] };

export default async function Geo({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const c = await pageContext(searchParams, "sites");
  const v = c.viewer;
  const site0 = await siteForClient(c.client.id, id, visibleCompanies(v));
  if (!site0) notFound();
  const site = site0;
  const edit = canEdit(v);
  const tab = (c.one("tab") in TABS ? c.one("tab") : "audit") as keyof typeof TABS;
  const [latest, done, aiTraffic] = await Promise.all([
    db.geoAudit.findFirst({ where: { siteId: id }, orderBy: { createdAt: "desc" } }),
    db.geoAudit.findFirst({ where: { siteId: id, status: "done" }, orderBy: { createdAt: "desc" } }),
    webBy(id, lastNDays(30), "referrer", 200),
  ]);
  const facts = (done?.pages ?? {}) as Facts;
  const busy = latest && (latest.status === "queued" || latest.status === "running");
  const ai = aiTraffic.filter((r) => /chatgpt|openai|perplexity|claude\.ai|gemini|copilot|you\.com|poe\.com|deepseek/.test(r.key));
  const aiSessions = ai.reduce((a, r) => a + r.sessions, 0);
  const aiConv = ai.reduce((a, r) => a + r.conversions, 0);
  const brand = site.company.name.split(" ").slice(0, 2).join(" ");

  return (
    <>
      <SiteNav id={id} active="/geo" name={site.name} domain={siteLabel(site)} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-[200px_200px_1fr_auto]">
        <div className="card text-center">
          <div className="text-xs text-muted">AI-readiness score</div>
          <div className={`text-4xl font-bold ${(done?.score ?? 0) >= 75 ? "text-good" : (done?.score ?? 0) >= 50 ? "text-amber-600" : "text-bad"}`}>{done?.score ?? "—"}</div>
          <div className="text-xs text-muted">{done ? `${done.createdAt.toISOString().slice(0, 10)} · ${facts.pages?.length ?? 0} pages` : "not audited yet"}</div>
        </div>
        <div className="card text-center">
          <div className="text-xs text-muted">Visits from AI assistants (30d)</div>
          <div className="text-4xl font-bold">{aiSessions}</div>
          <div className="text-xs text-muted">{aiConv} conversions · {ai.map((r) => r.key).join(", ") || "none yet"}</div>
        </div>
        <div className="card text-sm text-muted">
          GEO is how well ChatGPT, Claude, Perplexity, Gemini and Google AI Overviews can <b>reach</b>, <b>understand</b> and <b>trust</b> this site — and whether they actually <b>name the brand</b> when people ask.
        </div>
        {edit && (
          <form action={startGeoAction} className="card flex items-center">
            <input type="hidden" name="id" value={id} />
            <button className="btn" disabled={!!busy}>{busy ? "Auditing…" : "Run GEO audit"}</button>
          </form>
        )}
      </div>
      {latest?.status === "failed" && <div className="card mb-4 text-sm text-bad">Last audit failed: {latest.error}</div>}

      <nav className="mb-4 flex flex-wrap gap-1 border-b border-line">
        {Object.entries(TABS).map(([k, l]) => <Link key={k} href={qs(c.sp, { tab: k })} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-accent font-medium" : "border-transparent text-muted"}`}>{l}</Link>)}
      </nav>
      {tab === "audit" && <Audit />}
      {tab === "pages" && <Pages />}
      {tab === "fixes" && <Fixes />}
      {tab === "visibility" && <Visibility />}
      {tab === "bots" && <Bots />}
    </>
  );

  function Audit() {
    if (!done) return <div className="card text-sm text-muted">Run the GEO audit to see how ready the site is for AI assistants.</div>;
    const checks = (done.checks ?? []) as GeoCheck[];
    const groups = [...new Set(checks.map((x) => x.group))];
    return (
      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g} className="card">
              <h2 className="mb-2 font-semibold">{g}</h2>
              <ul className="space-y-3">
                {checks.filter((x) => x.group === g).map((x) => (
                  <li key={x.id} className="flex gap-3">
                    <span className={`mt-0.5 w-4 text-center font-bold ${TONE[x.status]}`}>{ICON[x.status]}</span>
                    <div className="min-w-0 text-sm">
                      <div className="font-medium">{x.label}</div>
                      <div className="text-muted">{x.detail}</div>
                      {x.status !== "pass" && x.fix && <div className="mt-1 rounded bg-bg p-2 text-xs">{x.fix}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="card">
          <h2 className="mb-2 font-semibold">AI review</h2>
          {done.aiReview ? <Markdown text={done.aiReview} /> : <p className="text-sm text-muted">{claudeEnabled() ? "No review in this audit." : "Set ANTHROPIC_API_KEY on the server to add a Claude-written review: how assistants would describe the business, unanswered buyer questions, prioritised fixes and a draft llms.txt."}</p>}
        </div>
      </div>
    );
  }

  function Pages() {
    const pages = [...(facts.pages ?? [])].sort((a, b) => a.score - b.score);
    if (!pages.length) return <div className="card text-sm text-muted">Run the GEO audit to score each page.</div>;
    return (
      <div className="card">
        <p className="mb-3 text-sm text-muted">How quotable each page is for an AI assistant (0–100): a direct answer up front, questions answered under headings, concrete facts, lists or tables, structured data, freshness. Lowest first — fix these first.</p>
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Page</th><th className="num">Score</th><th className="num">Words</th><th>Add</th></tr></thead>
            <tbody>
              {pages.map((p) => (
                <tr key={p.url}>
                  <td className="!whitespace-normal min-w-56 break-all"><b>{p.title || "(no title)"}</b><div className="text-xs text-muted">{p.url}</div></td>
                  <td className={`num font-semibold ${p.score >= 75 ? "text-good" : p.score >= 50 ? "text-amber-600" : "text-bad"}`}>{p.score}</td>
                  <td className="num">{p.words}</td>
                  <td className="!whitespace-normal min-w-64 text-xs"><ul className="list-disc ps-4">{p.missing.slice(0, 3).map((m) => <li key={m}>{m}</li>)}</ul></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  async function Fixes() {
    const x = await generatorInputs(site);
    const type = c.one("type") || "Organization";
    const faqPages = (facts.pages ?? []).filter((p) => p.faqs?.length);
    const pick = c.one("page") || faqPages[0]?.url || "";
    const items: { title: string; where: string; body: string; file: string }[] = [
      { title: "llms.txt", where: `Upload to ${x.origin}/llms.txt — a plain summary of the business and its key pages for AI assistants.`, body: generate("llms", x), file: "llms" },
      { title: `${type} structured data`, where: "Paste into the <head> of the home page. Check the address and logo fields before publishing.", body: generate("organization", x, { type }), file: "organization" },
      { title: "WebSite structured data", where: "Paste into the <head> of the home page.", body: generate("website", x), file: "website" },
      { title: "FAQ structured data", where: pick ? `Paste into the <head> of ${pick}. Only mark up questions that are visible on that page.` : "Built from question headings with answers under them.", body: generate("faq", x, { page: pick }), file: "faq" },
    ];
    return (
      <div className="space-y-4">
        {!done && <div className="card text-sm text-amber-700">Run the GEO audit (and an SEO crawl) first — these are built from the site's own content.</div>}
        <form method="get" className="card flex flex-wrap items-end gap-3 text-sm">
          <input type="hidden" name="tab" value="fixes" />
          <label><span className="label">Business type</span>
            <select className="input" name="type" defaultValue={type}>{["Organization", "LocalBusiness", "RealEstateAgent", "Corporation", "ProfessionalService", "Store", "Restaurant", "MedicalBusiness", "EducationalOrganization"].map((t) => <option key={t}>{t}</option>)}</select></label>
          {faqPages.length > 0 && <label className="min-w-64 flex-1"><span className="label">FAQ for page</span><select className="input" name="page" defaultValue={pick}>{faqPages.map((p) => <option key={p.url} value={p.url}>{p.title || p.url} ({p.faqs!.length} Q&A)</option>)}</select></label>}
          <button className="btn-ghost">Update</button>
        </form>
        <div className="grid gap-4 xl:grid-cols-2">
          {items.map((f) => (
            <div key={f.title} className="card">
              <div className="mb-1 flex flex-wrap items-center gap-2"><h2 className="font-semibold">{f.title}</h2><a className="btn-ghost ms-auto !py-1 text-xs" href={`/api/sites/${id}/generate?${new URLSearchParams({ file: f.file, type, page: pick, download: "1" })}`}>Download</a><CopyButton text={f.body} /></div>
              <p className="mb-2 text-xs text-muted">{f.where}</p>
              <pre className="max-h-80 overflow-auto rounded-lg bg-bg p-3 text-xs">{f.body}</pre>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted">sitemap.xml and robots.txt (with your choice for AI crawlers) are on the <Link className="text-accent underline" href={`/sites/${id}/seo?tab=generate`}>SEO</Link> page.</p>
      </div>
    );
  }

  async function Visibility() {
    const prompts = await db.aiPrompt.findMany({ where: { siteId: id }, include: { results: { orderBy: { checkedAt: "desc" }, take: 40 } }, orderBy: { createdAt: "asc" } });
    const engines = ENGINES.map((e) => ({ label: e.label, on: e.enabled() }));
    const anyOn = engines.some((e) => e.on);
    // Latest answer per question and engine, for share of voice.
    const latestRows = prompts.flatMap((p) => { const seen = new Set<string>(); return p.results.filter((r) => !seen.has(r.engine) && seen.add(r.engine)); });
    const sov = shareOfVoice(latestRows);
    const byEngine = [...new Set(latestRows.map((r) => r.engine))].map((e) => ({ engine: e, ...shareOfVoice(latestRows.filter((r) => r.engine === e)), cited: latestRows.filter((r) => r.engine === e && r.cited).length }));
    const all = prompts.flatMap((p) => p.results);
    const weeks = [...new Set(all.map((r) => weekOf(r.checkedAt)))].sort();
    const trend = weeks.map((w) => { const rs = all.filter((r) => weekOf(r.checkedAt) === w); return { w, rate: rs.length ? Math.round((rs.filter((r) => r.mentioned).length / rs.length) * 100) : 0 }; });
    const tracked = new Set(prompts.map((p) => p.prompt.toLowerCase()));
    const gsc = site.gscRefreshEnc ? await gscQuery(site, lastNDays(90), "query", 1000).catch(() => null) : null;
    const suggestions = [...new Set([...(facts.suggestedQuestions ?? []), ...questionQueries((gsc ?? []).map((g) => ({ query: g.key, impressions: g.impressions }))).map((q) => q.query).slice(0, 10)])].filter((q) => !tracked.has(q.toLowerCase())).slice(0, 16);
    return (
      <div className="space-y-4">
        <div className="card text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted">Engines:</span>
            {engines.map((e) => <span key={e.label} className={`pill ${e.on ? "bg-green-50 text-good" : "bg-bg text-muted"}`}>{e.on ? "●" : "○"} {e.label}</span>)}
            {edit && anyOn && <span className="ms-auto"><TestEngines siteId={id} /></span>}
          </div>
          {!engines.every((e) => e.on) && <p className="mt-1 text-xs text-muted">Add the missing keys (OpenAI, Perplexity, Gemini, Claude) in Admin → Platforms to ask those assistants too. Each question is asked weekly.</p>}
        </div>
        {latestRows.length > 0 && (
          <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
            <div className="card">
              <h2 className="font-semibold">Share of voice</h2>
              <p className="mb-2 text-xs text-muted">Latest answer to each question from each engine. “Share” = brand mentions out of all the names the assistants listed.</p>
              <div className="mb-3 grid grid-cols-3 gap-2 text-center">
                <div><div className="text-2xl font-bold">{sov.mentionRate}%</div><div className="text-xs text-muted">answers name {prompts[0]?.brand ?? brand}</div></div>
                <div><div className="text-2xl font-bold">{sov.share}%</div><div className="text-xs text-muted">share of names</div></div>
                <div><div className="text-2xl font-bold">{latestRows.filter((r) => r.cited).length}</div><div className="text-xs text-muted">answers cite the site</div></div>
              </div>
              <div className="overflow-x-auto"><table className="tbl"><thead><tr><th>Engine</th><th className="num">Named in</th><th className="num">Share</th><th className="num">Cites site</th></tr></thead>
                <tbody>{byEngine.map((e) => <tr key={e.engine}><td>{e.engine}</td><td className="num">{e.mentionRate}%</td><td className="num">{e.share}%</td><td className="num">{e.cited}/{e.answers}</td></tr>)}</tbody></table></div>
            </div>
            <div className="card">
              <h2 className="font-semibold">Who the assistants name instead</h2>
              {sov.top.length ? <Chart height={220} option={barOption(sov.top.map((t) => t.name), [{ name: "Answers naming them", data: sov.top.map((t) => t.mentions), color: "#94a3b8" }], true)} /> : <p className="text-sm text-muted">No other names yet.</p>}
              {trend.length > 1 && <><h3 className="mt-2 text-sm font-semibold">Brand named, by week</h3><Chart height={160} option={lineOption(trend.map((t) => t.w), [{ name: "% of answers", data: trend.map((t) => t.rate), color: "#c4973a" }])} /></>}
            </div>
          </div>
        )}
        <div className="card">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">Questions we track</h2>
            {edit && prompts.length > 0 && anyOn && <form action={checkPromptsAction} className="ms-auto"><input type="hidden" name="siteId" value={id} /><button className="btn-ghost">Check now</button></form>}
          </div>
          <div className="space-y-3">
            {prompts.map((p) => {
              const latestByEngine = new Map<string, (typeof p.results)[number]>();
              for (const r of p.results) if (!latestByEngine.has(r.engine)) latestByEngine.set(r.engine, r);
              return (
                <div key={p.id} className="rounded-lg border border-line p-3 text-sm">
                  <div className="flex items-start gap-2">
                    <div className="flex-1"><b>“{p.prompt}”</b> <span className="text-muted">· brand: {p.brand}</span></div>
                    {edit && <form action={deletePromptAction}><input type="hidden" name="siteId" value={id} /><input type="hidden" name="id" value={p.id} /><button className="text-xs text-bad">Remove</button></form>}
                  </div>
                  <div className="mt-2 grid gap-2 md:grid-cols-2">
                    {[...latestByEngine.values()].map((r) => (
                      <details key={r.id} className="rounded bg-bg p-2">
                        <summary className="cursor-pointer">
                          <span className="font-medium">{r.engine}</span>{" "}
                          <span className={r.mentioned ? "text-good" : "text-bad"}>{r.mentioned ? `mentioned${r.position ? ` · #${r.position}` : ""}` : "not mentioned"}</span>
                          {r.cited && <span className="text-good"> · site cited</span>}
                          <span className="text-xs text-muted"> · {r.checkedAt.toISOString().slice(0, 10)}</span>
                          {r.competitors && <div className="text-xs text-muted">Also named: {r.competitors}</div>}
                          {r.sources && <div className="text-xs text-muted">Sources: {r.sources}</div>}
                        </summary>
                        <div className="mt-2 max-h-80 overflow-auto"><Markdown text={r.answer} /></div>
                      </details>
                    ))}
                    {!latestByEngine.size && <span className="text-xs text-muted">Not checked yet.</span>}
                  </div>
                </div>
              );
            })}
          </div>
          {edit && (
            <form action={addPromptAction} className="mt-3 grid gap-2 md:grid-cols-[1fr_200px_auto]">
              <input type="hidden" name="siteId" value={id} />
              <input className="input" name="prompt" placeholder="e.g. Best compounds in New Cairo with installment plans?" required />
              <input className="input" name="brand" defaultValue={brand} required />
              <button className="btn-ghost">Track question</button>
            </form>
          )}
        </div>
        {edit && suggestions.length > 0 && (
          <div className="card">
            <h2 className="font-semibold">Suggested questions</h2>
            <p className="mb-2 text-xs text-muted">From the GEO audit{gsc ? " and your Search Console question searches" : ""}. Track the ones a buyer would really ask.</p>
            <ul className="space-y-1 text-sm">
              {suggestions.map((q) => (
                <li key={q} className="flex items-center gap-2">
                  <span className="flex-1">{q}</span>
                  <form action={trackSuggestedAction}><input type="hidden" name="siteId" value={id} /><input type="hidden" name="prompt" value={q} /><input type="hidden" name="brand" value={brand} /><button className="text-xs text-accent hover:underline">Track</button></form>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }

  async function Bots() {
    const since = new Date(Date.now() - 90 * 86_400_000);
    const [byBot, byDay, byPath, byStatus, last] = await Promise.all([
      db.aiBotHit.groupBy({ by: ["bot"], where: { siteId: id, day: { gte: since } }, _sum: { hits: true }, orderBy: { _sum: { hits: "desc" } } }),
      db.aiBotHit.groupBy({ by: ["day"], where: { siteId: id, day: { gte: since } }, _sum: { hits: true }, orderBy: { day: "asc" } }),
      db.aiBotHit.groupBy({ by: ["path"], where: { siteId: id, day: { gte: since } }, _sum: { hits: true }, orderBy: { _sum: { hits: "desc" } }, take: 30 }),
      db.aiBotHit.groupBy({ by: ["status"], where: { siteId: id, day: { gte: since } }, _sum: { hits: true } }),
      db.aiBotHit.findFirst({ where: { siteId: id }, orderBy: { day: "desc" }, select: { day: true } }),
    ]);
    const meta = new Map(LOG_BOTS.map((b) => [b.agent, b]));
    const total = byBot.reduce((a, b) => a + (b._sum.hits ?? 0), 0);
    const errors = byStatus.filter((s) => s.status >= 400).reduce((a, s) => a + (s._sum.hits ?? 0), 0);
    const api = `curl -X POST -H "Authorization: Bearer YOUR_API_KEY" --data-binary @/var/log/nginx/access.log.1 ${process.env.APP_URL ?? ""}/api/v1/sites/${id}/access-log`;
    return (
      <div className="space-y-4">
        <div className="card space-y-2 text-sm">
          <p>AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Google-Extended…) don&apos;t run JavaScript, so the tracking code can&apos;t see them. Your web server&apos;s <b>access log</b> can: upload it here, or send it automatically every day. Bots are recognised by their user agent{site.path ? `; only requests under ${site.path} count` : ""}. Uploading a day again replaces that day&apos;s counts.</p>
          {edit && <BotLogUpload siteId={id} />}
          <details className="text-xs"><summary className="cursor-pointer text-muted">Send it automatically (cron on your server)</summary>
            <p className="mt-1">Create an API key with the “write” permission in Settings → API, then add a daily cron job:</p>
            <div className="mt-1 flex items-start gap-2"><pre className="flex-1 overflow-x-auto rounded bg-bg p-2">{api}</pre><CopyButton text={api} /></div>
          </details>
        </div>
        {total ? (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="card text-center"><div className="text-xs text-muted">Bot page requests (90 days)</div><div className="text-3xl font-bold">{total.toLocaleString()}</div><div className="text-xs text-muted">latest day {last?.day.toISOString().slice(0, 10)}</div></div>
              <div className="card text-center"><div className="text-xs text-muted">Bots seen</div><div className="text-3xl font-bold">{byBot.length}</div></div>
              <div className="card text-center"><div className="text-xs text-muted">Answered with an error (4xx/5xx)</div><div className={`text-3xl font-bold ${errors ? "text-bad" : "text-good"}`}>{total ? Math.round((errors / total) * 100) : 0}%</div></div>
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              <div className="card"><h2 className="mb-2 text-sm font-semibold">By bot</h2>
                <DataTable search={false} initialSort="hits" cols={[{ key: "bot", label: "Bot", sub: "who" }, { key: "hits", label: "Requests", fmt: "num" }]} rows={byBot.map((b) => ({ bot: b.bot, who: meta.get(b.bot) ? `${meta.get(b.bot)!.owner} · ${meta.get(b.bot)!.purpose}` : "", hits: b._sum.hits ?? 0 }))} /></div>
              <div className="card"><h2 className="mb-2 text-sm font-semibold">By day</h2>
                <Chart height={240} option={barOption(byDay.map((d) => d.day.toISOString().slice(5, 10)), [{ name: "Requests", data: byDay.map((d) => d._sum.hits ?? 0), color: "#2563eb" }])} /></div>
            </div>
            <div className="card"><h2 className="mb-2 text-sm font-semibold">Pages the bots read most</h2>
              <DataTable csvName="ai-bot-pages" initialSort="hits" cols={[{ key: "path", label: "Path", wrap: true }, { key: "hits", label: "Requests", fmt: "num" }]} rows={byPath.map((p) => ({ path: p.path, hits: p._sum.hits ?? 0 }))} /></div>
            {edit && <form action={clearBotHitsAction}><input type="hidden" name="siteId" value={id} /><button className="text-xs text-bad">Delete all bot data for this site</button></form>}
          </>
        ) : <div className="card text-sm text-muted">No bot data yet.</div>}
      </div>
    );
  }
}

/** Monday of the week, YYYY-MM-DD. */
function weekOf(d: Date) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}
