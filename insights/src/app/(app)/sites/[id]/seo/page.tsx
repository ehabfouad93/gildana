import Link from "next/link";
import { notFound } from "next/navigation";
import { crawlCompetitorsAction, disconnectGscAction, seoSettingsAction, startCrawlAction, suggestPageFixAction } from "@/app/actions/sites";
import { Chart } from "@/components/chart";
import { lineOption } from "@/components/charts";
import { CopyButton } from "@/components/copy";
import { SiteNav } from "@/components/site-nav";
import { DataTable } from "@/components/table";
import { claudeEnabled } from "@/lib/claude";
import { db } from "@/lib/db";
import { lastNDays, previousRange } from "@/lib/dates";
import { gscConfigured, gscQuery, gscRows } from "@/lib/gsc";
import { openaiEnabled } from "@/lib/openai";
import { pageContext, qs, type SP } from "@/lib/page";
import { ISSUE_LABEL } from "@/lib/seo";
import { cannibalization, decaying, lowCtr, strikingDistance } from "@/lib/seo-keywords";
import { TECH_LABEL, issueDiff } from "@/lib/seo-tech";
import { siteLabel } from "@/lib/site-origin";
import { canEdit, visibleCompanies } from "@/lib/tenancy";
import { siteForClient } from "@/lib/web";
import { GENERATED, generate, generatorInputs } from "@/modules/sites/generate";

export const metadata = { title: "SEO" };
export const dynamic = "force-dynamic";

const TABS = { issues: "Issues", pages: "Pages & AI fixes", keywords: "Keyword opportunities", competitors: "Competitors", generate: "Sitemap & robots.txt", search: "Search Console" } as const;
const SEV = { error: "bg-red-100 text-bad", warning: "bg-amber-100 text-amber-800", notice: "bg-slate-100 text-slate-600" } as const;
const LABEL: Record<string, string> = { ...ISSUE_LABEL, ...TECH_LABEL };
type Summary = Record<string, any>;

export default async function Seo({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const c = await pageContext(searchParams, "sites");
  const site = await db.site.findFirst({ where: { id, company: { clientId: c.client.id } }, include: { company: { select: { name: true } } } });
  if (!site || !(await siteForClient(c.client.id, id, visibleCompanies(c.viewer)))) notFound();
  const tab = (c.one("tab") in TABS ? c.one("tab") : "issues") as keyof typeof TABS;
  const own = { siteId: id, competitor: "" };
  const [crawl, recent, history] = await Promise.all([
    db.seoCrawl.findFirst({ where: own, orderBy: { createdAt: "desc" } }),
    db.seoCrawl.findMany({ where: { ...own, status: "done" }, orderBy: { createdAt: "desc" }, take: 2 }),
    db.seoCrawl.findMany({ where: { ...own, status: "done" }, orderBy: { createdAt: "asc" }, take: 20, select: { createdAt: true, score: true } }),
  ]);
  const [done, before] = recent;
  const summary = (done?.summary ?? {}) as Summary;
  const v = summary.vitals as Summary | null | undefined;
  const busy = crawl && (crawl.status === "queued" || crawl.status === "running");
  const edit = canEdit(c.viewer);
  const aiOn = claudeEnabled() || openaiEnabled();

  return (
    <>
      <SiteNav id={id} active="/seo" name={site.name} domain={siteLabel(site)} />
      <div className="mb-4 grid gap-3 md:grid-cols-[200px_1fr] xl:grid-cols-[200px_1fr_auto]">
        <div className="card text-center">
          <div className="text-xs text-muted">SEO health</div>
          <div className={`text-4xl font-bold ${(done?.score ?? 0) >= 80 ? "text-good" : (done?.score ?? 0) >= 50 ? "text-amber-600" : "text-bad"}`}>{done?.score ?? "—"}</div>
          <div className="text-xs text-muted">{done ? `${done.pagesDone} pages · ${done.createdAt.toISOString().slice(0, 10)}` : "not crawled yet"}</div>
          {done && <div className="mt-1 text-xs"><span className="text-bad">{summary.errors ?? 0} errors</span> · <span className="text-amber-700">{summary.warnings ?? 0} warnings</span></div>}
        </div>
        <div className="card grid grid-cols-2 gap-2 text-sm lg:grid-cols-4">
          <Check ok={summary.https} label="HTTPS" />
          <Check ok={summary.robotsTxt} label="robots.txt" />
          <Check ok={summary.sitemap} label={`Sitemap${summary.sitemapUrls ? ` (${summary.sitemapUrls} URLs)` : ""}`} />
          <Check ok={summary.llmsTxt} label="llms.txt" />
          <div><span className="text-muted">Indexable</span> <b>{summary.indexable ?? "—"}</b></div>
          <div><span className="text-muted">Avg. words</span> <b>{summary.avgWords ?? "—"}</b></div>
          <div><span className="text-muted">Avg. response</span> <b>{summary.avgMs ?? "—"} ms</b></div>
          <div><span className="text-muted">AI readiness</span> <b>{summary.geoScore ?? "—"}</b></div>
          {v ? (
            <>
              <div><span className="text-muted">Performance</span> <b>{v.performance}</b></div>
              <div><span className="text-muted">LCP</span> <b>{v.lcp}</b>{v.fieldLcpMs ? <span className="text-xs text-muted"> · field {Math.round(v.fieldLcpMs)} ms</span> : null}</div>
              <div><span className="text-muted">CLS</span> <b>{v.cls}</b></div>
              <div><span className="text-muted">INP (field)</span> <b>{v.fieldInpMs ? `${v.fieldInpMs} ms` : "—"}</b></div>
            </>
          ) : <div className="col-span-2 text-xs text-muted lg:col-span-4">Core Web Vitals come from Google PageSpeed Insights on the next crawl (public sites only).</div>}
        </div>
        {edit && (
          <div className="card flex flex-col justify-center gap-2 md:col-span-2 xl:col-span-1">
            <form action={startCrawlAction} className="flex flex-col gap-2">
              <input type="hidden" name="id" value={id} />
              <label className="text-xs text-muted">Max pages <input className="input !w-20 !py-1" name="maxPages" type="number" defaultValue={crawl?.maxPages ?? 200} /></label>
              <button className="btn" disabled={!!busy}>{busy ? `Crawling… ${crawl!.pagesDone}` : "Run crawl"}</button>
            </form>
            <form action={seoSettingsAction} className="text-xs text-muted">
              <input type="hidden" name="id" value={id} /><input type="hidden" name="competitors" value={site.competitors.join("\n")} />
              <label className="flex items-center gap-1.5"><input type="checkbox" name="autoCrawl" defaultChecked={site.autoCrawl} /> Re-crawl weekly</label>
              <button className="mt-1 underline">Save</button>
            </form>
            {crawl?.status === "failed" && <span className="text-xs text-bad">Last crawl failed: {crawl.error}</span>}
          </div>
        )}
      </div>
      {history.length > 1 && <div className="card mb-4"><Chart height={140} option={lineOption(history.map((h) => h.createdAt.toISOString().slice(0, 10)), [{ name: "SEO score", data: history.map((h) => h.score), color: "#c4973a" }])} /></div>}

      <nav className="mb-4 flex flex-wrap gap-1 border-b border-line">
        {Object.entries(TABS).map(([k, l]) => <Link key={k} href={qs(c.sp, { tab: k })} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-accent font-medium" : "border-transparent text-muted"}`}>{l}</Link>)}
      </nav>
      {tab === "issues" && (done ? <Issues crawlId={done.id} prevId={before?.id} prevAt={before?.createdAt} /> : <Empty />)}
      {tab === "pages" && (done ? <Pages crawlId={done.id} /> : <Empty />)}
      {tab === "keywords" && <Keywords />}
      {tab === "competitors" && <Competitors />}
      {tab === "generate" && <Generate />}
      {tab === "search" && <Search />}
    </>
  );

  function Empty() {
    return <div className="card text-sm text-muted">Run a crawl to see this.</div>;
  }

  async function Issues({ crawlId, prevId, prevAt }: { crawlId: string; prevId?: string; prevAt?: Date }) {
    const [issues, prev] = await Promise.all([
      db.seoIssue.findMany({ where: { crawlId }, orderBy: { url: "asc" } }),
      prevId ? db.seoIssue.findMany({ where: { crawlId: prevId }, select: { url: true, code: true } }) : Promise.resolve(null),
    ]);
    const diff = prev ? issueDiff(prev, issues) : null;
    const groups = new Map<string, typeof issues>();
    for (const i of issues) groups.set(i.code, [...(groups.get(i.code) ?? []), i]);
    const order = { error: 0, warning: 1, notice: 2 } as Record<string, number>;
    const sorted = [...groups.entries()].sort((a, b) => order[a[1][0].severity] - order[b[1][0].severity] || b[1].length - a[1].length);
    const newKeys = new Set(diff?.added.map((i) => `${i.code}|${i.url}`) ?? []);
    return (
      <div className="space-y-2">
        {diff && (
          <div className="card text-sm">
            <b>Since the crawl of {prevAt!.toISOString().slice(0, 10)}:</b> <span className="text-bad">{diff.added.length} new</span> · <span className="text-good">{diff.fixed.length} fixed</span>
            {diff.fixed.length > 0 && (
              <details className="mt-1"><summary className="cursor-pointer text-xs text-muted">Fixed</summary>
                <ul className="mt-1 space-y-0.5 text-xs">{diff.fixed.slice(0, 100).map((i, k) => <li key={k} className="break-all"><span className="text-good">✓</span> {LABEL[i.code] ?? i.code} — {i.url}</li>)}</ul>
              </details>
            )}
          </div>
        )}
        {sorted.map(([code, list]) => {
          const fresh = list.filter((i) => newKeys.has(`${i.code}|${i.url}`)).length;
          return (
            <details key={code} className="card !p-0">
              <summary className="flex cursor-pointer flex-wrap items-center gap-3 p-3">
                <span className={`pill ${SEV[list[0].severity as keyof typeof SEV]}`}>{list[0].severity}</span>
                <b className="text-sm">{LABEL[code] ?? code}</b>
                {fresh > 0 && <span className="pill bg-red-50 text-bad">{fresh} new</span>}
                <span className="ms-auto text-sm text-muted">{list.length} page{list.length > 1 ? "s" : ""}</span>
              </summary>
              <div className="overflow-x-auto"><table className="tbl"><tbody>{list.slice(0, 200).map((i) => <tr key={i.id}><td className="!whitespace-normal break-all">{newKeys.has(`${i.code}|${i.url}`) && <span className="me-1 text-bad">●</span>}{i.url}</td><td className="!whitespace-normal break-all text-xs text-muted">{i.detail}</td></tr>)}</tbody></table></div>
            </details>
          );
        })}
        {!sorted.length && <div className="card text-sm text-good">No issues found.</div>}
      </div>
    );
  }

  async function Pages({ crawlId }: { crawlId: string }) {
    const [pages, issues] = await Promise.all([db.seoPage.findMany({ where: { crawlId } }), db.seoIssue.groupBy({ by: ["url", "severity"], where: { crawlId }, _count: true })]);
    const weight = { error: 6, warning: 2, notice: 0.5 } as Record<string, number>;
    const score = new Map<string, number>();
    for (const i of issues) score.set(i.url, (score.get(i.url) ?? 0) + weight[i.severity] * i._count);
    const toFix = pages.filter((p) => p.status === 200 && !p.redirectTo).sort((a, b) => (score.get(b.url) ?? 0) - (score.get(a.url) ?? 0) || a.depth - b.depth).slice(0, 15);
    return (
      <div className="space-y-4">
        <div className="card">
          <h2 className="mb-1 font-semibold">Pages to fix first</h2>
          <p className="mb-3 text-xs text-muted">Ranked by the weight of their issues. {aiOn ? "“Suggest fixes” writes a new title, description, H1, opening answer and FAQ from the page's own content — copy what you like." : "Add a Claude or OpenAI key in Admin → Platforms to get AI-written fixes for each page."}</p>
          <div className="space-y-2">
            {toFix.map((p) => {
              const s = p.aiSuggestion as Summary | null;
              return (
                <details key={p.id} className="rounded-lg border border-line" open={!!s && c.one("open") === p.id}>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 p-3 text-sm">
                    <span className="min-w-0 flex-1 break-all"><b>{p.title || "(no title)"}</b><span className="block text-xs text-muted">{p.url}</span></span>
                    <span className="text-xs text-muted">{p.wordCount} words · issue weight {Math.round(score.get(p.url) ?? 0)}</span>
                    {s && <span className="pill bg-green-50 text-good">AI fixes ready</span>}
                  </summary>
                  <div className="space-y-3 border-t border-line p-3 text-sm">
                    {edit && aiOn && (
                      <form action={suggestPageFixAction}><input type="hidden" name="pageId" value={p.id} /><button className="btn-ghost !py-1 text-xs">{s ? "Suggest again" : "Suggest fixes with AI"}</button></form>
                    )}
                    {s && <Suggestion s={s} current={{ title: p.title, description: p.description, h1: p.h1 }} />}
                  </div>
                </details>
              );
            })}
          </div>
        </div>
        <div className="card">
          <h2 className="mb-2 font-semibold">All crawled pages</h2>
          <DataTable csvName="seo-pages" initialSort="depth" cols={[
            { key: "url", label: "URL", sub: "title", wrap: true }, { key: "status", label: "Status", fmt: "num" }, { key: "ms", label: "ms", fmt: "num" },
            { key: "words", label: "Words", fmt: "num" }, { key: "titleLen", label: "Title len.", fmt: "num" }, { key: "descLen", label: "Desc. len.", fmt: "num" },
            { key: "h1Count", label: "H1s", fmt: "num" }, { key: "internal", label: "Int. links", fmt: "num" }, { key: "noAlt", label: "No alt", fmt: "num" }, { key: "schema", label: "Schema", wrap: true }, { key: "depth", label: "Depth", fmt: "num" },
          ]} rows={pages.map((p) => ({ url: p.url, title: p.title, status: p.status, ms: p.ms, words: p.wordCount, titleLen: p.title.length, descLen: p.description.length, h1Count: p.h1Count, internal: p.internalLinks, noAlt: p.imagesNoAlt, schema: p.schemaTypes, depth: p.depth }))} />
        </div>
      </div>
    );
  }

  async function Keywords() {
    if (!site!.gscRefreshEnc) return <ConnectGsc why="Keyword opportunities come from Google Search Console: the searches you already appear for, with clicks, impressions and position." />;
    const r = lastNDays(28), p = previousRange(r);
    const [rows, pagesNow, pagesBefore] = await Promise.all([gscRows(site!, r, ["query", "page"], 5000), gscQuery(site!, r, "page", 1000), gscQuery(site!, p, "page", 1000)]).catch((e: Error) => { throw new Error(`Search Console: ${e.message}`); });
    const kw = (rows ?? []).map((x) => ({ query: x.keys[0], page: x.keys[1], clicks: x.clicks, impressions: x.impressions, ctr: x.ctr, position: x.position }));
    const near = strikingDistance(kw).slice(0, 100), weak = lowCtr(kw).slice(0, 100), cannibal = cannibalization(kw).slice(0, 50), decay = decaying(pagesNow ?? [], pagesBefore ?? []).slice(0, 50);
    const path = (u: string) => { try { return new URL(u).pathname; } catch { return u; } };
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted">Last 28 days ({r.from} → {r.to}) from Search Console{site!.path ? `, pages under ${site!.path} only` : ""}. “Extra clicks” estimates the monthly clicks gained by reaching position 3 (or a normal CTR for the position) with the same impressions.</p>
        <div className="card">
          <h2 className="font-semibold">Close to the top — positions 4 to 20</h2>
          <p className="mb-2 text-xs text-muted">Improve the ranking page for these: answer the query in a heading, add depth and internal links from strong pages.</p>
          <DataTable csvName="seo-striking-distance" initialSort="gain" cols={[{ key: "query", label: "Search", sub: "page", wrap: true }, { key: "position", label: "Position", fmt: "dec" }, { key: "impressions", label: "Impr.", fmt: "num" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "gain", label: "Extra clicks", fmt: "num" }]}
            rows={near.map((x) => ({ ...x, page: path(x.page) }))} />
        </div>
        <div className="card">
          <h2 className="font-semibold">Ranking but not clicked</h2>
          <p className="mb-2 text-xs text-muted">Click-through is less than half the usual for the position: rewrite the title and description (Pages & AI fixes can draft them).</p>
          <DataTable csvName="seo-low-ctr" initialSort="gain" cols={[{ key: "query", label: "Search", sub: "page", wrap: true }, { key: "position", label: "Position", fmt: "dec" }, { key: "impressions", label: "Impr.", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "expected", label: "Usual CTR", fmt: "pct" }, { key: "gain", label: "Extra clicks", fmt: "num" }]}
            rows={weak.map((x) => ({ ...x, page: path(x.page) }))} />
        </div>
        <div className="grid gap-4 xl:grid-cols-2">
          <div className="card">
            <h2 className="font-semibold">Pages competing for the same search</h2>
            <p className="mb-2 text-xs text-muted">Pick one page for each search: merge or differentiate the others, and link them to the chosen one.</p>
            {cannibal.length ? (
              <ul className="space-y-2 text-sm">
                {cannibal.map((x) => (
                  <li key={x.query} className="rounded-lg border border-line p-2">
                    <b>{x.query}</b> <span className="text-xs text-muted">· {x.impressions.toLocaleString()} impr. · {x.clicks} clicks</span>
                    <ul className="mt-1 text-xs">{x.pages.map((pg) => <li key={pg.page} className="break-all">{path(pg.page)} <span className="text-muted">— pos. {pg.position}, {pg.impressions} impr.</span></li>)}</ul>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">None found.</p>}
          </div>
          <div className="card">
            <h2 className="font-semibold">Losing clicks</h2>
            <p className="mb-2 text-xs text-muted">Pages with 30%+ fewer clicks than the 28 days before ({p.from} → {p.to}): refresh content, check for new competitors or technical problems.</p>
            <DataTable search={false} initialSort="lost" cols={[{ key: "page", label: "Page", wrap: true }, { key: "before", label: "Before", fmt: "num" }, { key: "after", label: "Now", fmt: "num" }, { key: "change", label: "Change %", fmt: "num" }, { key: "lost", label: "Lost", fmt: "num" }]}
              rows={decay.map((x) => ({ ...x, page: path(x.page) }))} />
          </div>
        </div>
      </div>
    );
  }

  async function Competitors() {
    const [mine, theirs] = await Promise.all([
      Promise.resolve(done),
      db.seoCrawl.findMany({ where: { siteId: id, competitor: { in: site!.competitors } }, orderBy: { createdAt: "desc" } }),
    ]);
    const latest = site!.competitors.map((comp) => ({ comp, last: theirs.find((x) => x.competitor === comp), ready: theirs.find((x) => x.competitor === comp && x.status === "done") }));
    const cols = [{ name: siteLabel(site!), crawl: mine }, ...latest.map((l) => ({ name: l.comp, crawl: l.ready }))];
    const sum = (x: typeof mine | undefined) => (x?.summary ?? {}) as Summary;
    const rows: [string, (s: Summary, cr: NonNullable<typeof mine>) => string | number][] = [
      ["SEO health", (_, cr) => cr.score ?? "—"], ["AI readiness (GEO)", (s) => s.geoScore ?? "—"], ["Pages crawled", (_, cr) => cr.pagesDone],
      ["Average words per page", (s) => s.avgWords ?? "—"], ["Pages with structured data", (s, cr) => cr.pagesDone ? `${Math.round(((s.withSchema ?? 0) / cr.pagesDone) * 100)}%` : "—"],
      ["Pages with FAQs", (s) => s.faqPages ?? "—"], ["Schema types", (s) => Object.keys(s.schemaTypes ?? {}).slice(0, 5).join(", ") || "—"],
      ["Errors / warnings", (s) => `${s.errors ?? 0} / ${s.warnings ?? 0}`], ["Avg. response", (s) => `${s.avgMs ?? "—"} ms`],
      ["Mobile performance (PSI)", (s) => s.vitals?.performance ?? "—"], ["LCP", (s) => s.vitals?.lcp || "—"],
      ["Sitemap / robots.txt / llms.txt", (s) => [s.sitemap, s.robotsTxt, s.llmsTxt].map((b) => (b ? "✓" : "✗")).join(" ")],
    ];
    return (
      <div className="space-y-4">
        {edit && (
          <div className="card text-sm">
            <form action={seoSettingsAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={id} />{site!.autoCrawl && <input type="hidden" name="autoCrawl" value="on" />}
              <label className="min-w-64 flex-1"><span className="label">Competitors — up to 3 sites (a domain or a section, one per line)</span>
                <textarea className="input font-mono text-xs" rows={3} name="competitors" defaultValue={site!.competitors.join("\n")} placeholder={"competitor.com\nother.com/their-project"} /></label>
              <button className="btn-ghost">Save</button>
            </form>
            {site!.competitors.length > 0 && <form action={crawlCompetitorsAction} className="mt-2"><input type="hidden" name="id" value={id} /><button className="btn">Crawl competitors now</button> <span className="text-xs text-muted">40 pages each; they're re-crawled with your weekly crawl.</span></form>}
          </div>
        )}
        {latest.some((l) => l.last && (l.last.status === "queued" || l.last.status === "running")) && <p className="text-sm text-muted">Crawling competitors… refresh in a minute.</p>}
        {latest.filter((l) => l.last?.status === "failed").map((l) => <p key={l.comp} className="text-sm text-bad">{l.comp}: {l.last!.error}</p>)}
        {cols.length > 1 ? (
          <div className="card overflow-x-auto">
            <table className="tbl">
              <thead><tr><th></th>{cols.map((col) => <th key={col.name} className="!normal-case">{col.name}</th>)}</tr></thead>
              <tbody>
                {rows.map(([label, f]) => (
                  <tr key={label}><td className="text-muted">{label}</td>{cols.map((col) => <td key={col.name}>{col.crawl ? String(f(sum(col.crawl), col.crawl)) : "—"}</td>)}</tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">Each site's figures come from its own latest crawl (yours: {done ? done.createdAt.toISOString().slice(0, 10) : "none yet"}).</p>
          </div>
        ) : <div className="card text-sm text-muted">Add competitors above to compare SEO health, content depth, structured data, speed and AI readiness side by side.</div>}
      </div>
    );
  }

  async function Generate() {
    const x = await generatorInputs(site!);
    const o = { aiSearch: c.one("aiSearch") || "allow", aiTraining: c.one("aiTraining") || "allow", disallow: c.one("disallow") ?? "", type: c.one("type") || "Organization" };
    const link = (file: string, download = false) => `/api/sites/${id}/generate?${new URLSearchParams({ file, ...o, ...(download ? { download: "1" } : {}) })}`;
    const files: { key: keyof typeof GENERATED; title: string; where: string }[] = [
      { key: "sitemap", title: "sitemap.xml", where: `Upload to ${x.origin}${x.path}/sitemap.xml and submit it in Search Console. ${x.indexablePages.length} indexable pages from the latest crawl.` },
      { key: "robots", title: "robots.txt", where: `Upload to ${x.origin}/robots.txt (it always lives at the domain root${site!.path ? " and applies to the whole domain — merge with the existing file if this is a section" : ""}).` },
    ];
    return (
      <div className="space-y-4">
        {!x.crawl && <div className="card text-sm text-amber-700">Run a crawl first — the sitemap is built from the crawled, indexable pages.</div>}
        <form method="get" className="card grid gap-3 text-sm md:grid-cols-4">
          <input type="hidden" name="tab" value="generate" />
          <label><span className="label">AI assistants' search (ChatGPT, Claude, Perplexity)</span><select className="input" name="aiSearch" defaultValue={o.aiSearch}><option value="allow">Allow — needed to be cited</option><option value="block">Block</option></select></label>
          <label><span className="label">AI model training (GPTBot, ClaudeBot, Google-Extended…)</span><select className="input" name="aiTraining" defaultValue={o.aiTraining}><option value="allow">Allow</option><option value="block">Block</option></select></label>
          <label><span className="label">Keep crawlers out of (paths)</span><input className="input" name="disallow" defaultValue={o.disallow} placeholder="/wp-admin/ /cart /checkout" /></label>
          <div className="flex items-end"><button className="btn-ghost">Update preview</button></div>
        </form>
        <div className="grid gap-4 xl:grid-cols-2">
          {files.map((f) => {
            const body = generate(f.key, x, o);
            return (
              <div key={f.key} className="card">
                <div className="mb-1 flex flex-wrap items-center gap-2"><h2 className="font-semibold">{f.title}</h2><a className="btn-ghost ms-auto !py-1 text-xs" href={link(f.key, true)}>Download</a><CopyButton text={body} /></div>
                <p className="mb-2 text-xs text-muted">{f.where}</p>
                <pre className="max-h-80 overflow-auto rounded-lg bg-bg p-3 text-xs">{body}</pre>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted">llms.txt and structured data (Organization, FAQ) for AI assistants are on the <Link className="text-accent underline" href={`/sites/${id}/geo`}>GEO</Link> page.</p>
      </div>
    );
  }

  async function Search() {
    if (!site!.gscRefreshEnc) return <ConnectGsc why="Connect Google Search Console to see the queries and pages that bring organic traffic, with clicks, impressions, CTR and average position." />;
    const r = c.one("days") ? c.range : lastNDays(28);
    const [queries, pages, daily] = await Promise.all([gscQuery(site!, r, "query"), gscQuery(site!, r, "page"), gscQuery(site!, r, "date", 500)]).catch(() => [null, null, null]);
    return (
      <div className="space-y-4">
        <div className="card flex flex-wrap items-center gap-3 text-sm">
          <span>Property <b>{site!.gscProperty || "(none matched this domain)"}</b>{site!.path ? <> · pages under <b>{site!.path}</b></> : null} · {r.from} → {r.to}</span>
          <form action={disconnectGscAction} className="ms-auto"><input type="hidden" name="id" value={id} /><button className="text-xs text-bad">Disconnect</button></form>
        </div>
        {daily && <div className="card"><Chart height={220} option={lineOption(daily.map((d: any) => d.key), [{ name: "Clicks", data: daily.map((d: any) => d.clicks), color: "#2563eb" }, { name: "Impressions", data: daily.map((d: any) => d.impressions), axis: 1, color: "#c4973a" }], ["", ""])} /></div>}
        <div className="grid gap-4 xl:grid-cols-2">
          {[["Queries", queries], ["Pages", pages]].map(([label, rows]) => (
            <div key={label as string} className="card">
              <h2 className="mb-2 text-sm font-semibold">{label as string}</h2>
              <DataTable csvName={`gsc-${String(label).toLowerCase()}`} initialSort="clicks" cols={[{ key: "key", label: label as string, wrap: true }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "impressions", label: "Impr.", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "position", label: "Position", fmt: "dec" }]} rows={(rows as any[]) ?? []} />
            </div>
          ))}
        </div>
      </div>
    );
  }

  function ConnectGsc({ why }: { why: string }) {
    return (
      <div className="card space-y-2 text-sm">
        <p>{why}</p>
        {c.one("gsc") && <p className="text-bad">{c.one("gsc")}</p>}
        {gscConfigured() ? <a className="btn" href={`/api/oauth/gsc/start?site=${id}`}>Connect Search Console</a> : <p className="text-muted">Set GSC_CLIENT_ID / GSC_CLIENT_SECRET (or the Google Ads OAuth client) on the server to enable this.</p>}
      </div>
    );
  }
}

function Suggestion({ s, current }: { s: Summary; current: { title: string; description: string; h1: string } }) {
  const field = (label: string, now: string, next: unknown, limit?: number) => typeof next === "string" && next ? (
    <div>
      <div className="flex items-center gap-2"><span className="label !mb-0">{label}</span>{limit && <span className={`text-xs ${next.length > limit ? "text-bad" : "text-muted"}`}>{next.length} chars</span>}<span className="ms-auto"><CopyButton text={next} /></span></div>
      <div className="rounded bg-green-50 p-2">{next}</div>
      {now && <div className="mt-0.5 text-xs text-muted line-through">{now}</div>}
    </div>
  ) : null;
  const faqs = Array.isArray(s.faqs) ? (s.faqs as { q: string; a: string }[]) : [];
  const faqLd = faqs.length ? `<script type="application/ld+json">\n${JSON.stringify({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }, null, 2)}\n</script>` : "";
  return (
    <div className="space-y-3">
      {field("Title", current.title, s.title, 60)}
      {field("Meta description", current.description, s.description, 160)}
      {field("H1", current.h1, s.h1)}
      {field("Opening answer (first paragraph)", "", s.intro)}
      {faqs.length > 0 && (
        <div>
          <div className="flex items-center gap-2"><span className="label !mb-0">FAQ section</span><span className="ms-auto flex gap-1"><CopyButton text={faqs.map((f) => `${f.q}\n${f.a}`).join("\n\n")} /></span></div>
          <ul className="space-y-1 rounded bg-green-50 p-2">{faqs.map((f, i) => <li key={i}><b>{f.q}</b><br />{f.a}</li>)}</ul>
          <details className="mt-1 text-xs"><summary className="cursor-pointer text-muted">FAQ structured data (paste in the page's head)</summary><div className="mt-1 flex items-start gap-2"><pre className="flex-1 overflow-x-auto rounded bg-bg p-2">{faqLd}</pre><CopyButton text={faqLd} /></div></details>
        </div>
      )}
      {Array.isArray(s.keywords) && s.keywords.length > 0 && <div className="text-xs"><span className="text-muted">Target searches: </span>{(s.keywords as string[]).join(" · ")}</div>}
      {Array.isArray(s.notes) && s.notes.length > 0 && <ul className="list-disc ps-5 text-xs">{(s.notes as string[]).map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <p className="text-xs text-muted">Written by AI from the page's own content{s.at ? ` on ${String(s.at).slice(0, 10)}` : ""} — check facts before publishing.</p>
    </div>
  );
}

function Check({ ok, label }: { ok: boolean | undefined; label: string }) {
  return <div>{ok == null ? "○" : ok ? <span className="text-good">✓</span> : <span className="text-bad">✗</span>} {label}</div>;
}

