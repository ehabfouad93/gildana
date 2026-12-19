import Link from "next/link";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { DataTable } from "@/components/table";
import { db } from "@/lib/db";
import { pageContext, qs, type SP } from "@/lib/page";
import { daily, keywordTable, placementTable, searchTermTable, totals } from "@/lib/queries";
import { Story } from "@/components/story";
import { StatCard, short } from "@/components/bits";
import { delta } from "@/lib/metrics";
import { money } from "@/lib/format";
import { mrow } from "@/lib/rows";
import { scopedAccountIds } from "@/lib/tenancy";

export const metadata = { title: "Google Search" };

const TABS = { keywords: "Keywords", terms: "Search terms", placements: "Display & YouTube placements" } as const;

export default async function Google({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "google");
  const { range, t } = c;
  const accountIds = await scopedAccountIds(c.client.id, { companyId: c.companyId, platform: "GOOGLE", accountIds: c.acc.length ? c.acc : undefined, access: c.viewer.access });
  const scope = { ...c.scope, accountIds };
  const tab = (c.one("tab") in TABS ? c.one("tab") : "keywords") as keyof typeof TABS;
  const camps = new Map((await db.campaign.findMany({ where: { accountId: { in: accountIds } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));

  const [cur, before, series, kw, terms] = accountIds.length
    ? await Promise.all([totals(scope, range), totals(scope, c.prev), daily(scope, range), keywordTable(scope, range), searchTermTable(scope, range)])
    : [null, null, [], [], []];
  const m0 = (n: number) => money(n, scope.currency, 0);

  // This period on Google, in plain words: the cheapest keyword, money on searches that never converted, the weakest quality score.
  const lines: { tone: "good" | "bad" | "info"; text: React.ReactNode }[] = [];
  const solid = kw.filter((r) => r.m.conversions >= 10 && r.m.cpa != null).sort((x, y) => x.m.cpa! - y.m.cpa!);
  const bestKw = solid[0], worstKw = solid.length > 2 ? solid[solid.length - 1] : null;
  if (bestKw) lines.push({ tone: "good", text: <>&ldquo;{bestKw.text}&rdquo;: {Math.round(bestKw.m.conversions).toLocaleString("en-US")} conversions at {m0(bestKw.m.cpa!)} each.</> });
  const dead = terms.filter((r) => r.m.conversions === 0 && r.m.spend > 0).sort((x, y) => y.m.spend - x.m.spend);
  const deadSpend = dead.reduce((x, r) => x + r.m.spend, 0);
  const deadShown = !!(dead.length && cur && deadSpend >= cur.spend * 0.03);
  if (deadShown) lines.push({ tone: "bad", text: <>{m0(deadSpend)} went to {dead.length} searches that never converted, like &ldquo;{dead[0].term}&rdquo;.</> });
  const lowQs = kw.filter((r) => r.qs != null && r.qs <= 4 && r.m.spend > 0).sort((x, y) => y.m.spend - x.m.spend)[0];
  if (lowQs) lines.push({ tone: "info", text: <>Quality score {lowQs.qs} on &ldquo;{lowQs.text}&rdquo;: the ad and the page don&apos;t match the search well.</> });
  const title = bestKw && worstKw && worstKw.m.cpa! >= bestKw.m.cpa! * 2
    ? <>&ldquo;{bestKw.text}&rdquo; brings conversions for <em>{m0(bestKw.m.cpa!)}</em>. &ldquo;{worstKw.text}&rdquo; costs {(worstKw.m.cpa! / bestKw.m.cpa!).toFixed(0)}× more.</>
    : cur && cur.cpa != null ? <>Each conversion from Google cost <em>{m0(cur.cpa)}</em>.</> : <>Here is how your <em>searches</em> did.</>;

  const stat = (label: string, k: "spend" | "clicks" | "ctr" | "cpc" | "conversions" | "convRate", fmt: (n: number) => string, unit?: string, invert = false, color = "#12B76A") => {
    const v = cur?.[k] as number | null | undefined, p = before?.[k] as number | null | undefined;
    const d = delta(v ?? null, p ?? null), good = d == null ? null : invert ? d < 0 : d > 0;
    return <StatCard key={k} label={label} value={v == null ? "—" : fmt(v)} unit={unit} spark={series.map((x) => x[k] as number | null)} color={color}
      pill={d == null ? undefined : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}%`} tone={k === "spend" ? "flat" : good == null ? "flat" : good ? "good" : "bad"} />;
  };
  const counts = { keywords: kw.length, terms: terms.length, placements: 0 };

  return (
    <>
      <PageHeader title={t.google} sub="Keyword, search-term and placement performance across every Google Ads account">
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts.filter((a) => a.platform === "GOOGLE")} companies={c.companies} companyId={c.companyId} range={range} days={c.one("days")} showPlatform={false} extra={{ tab }} />
      </PageHeader>
      {!accountIds.length ? <div className="card text-sm text-muted">No Google Ads accounts connected.</div> : (
        <>
          {lines.length > 0 && <div className="mb-4"><Story kick="This period on Google" title={title} lines={lines} actions={deadShown ? <Link href={qs(c.sp, { tab: "terms" })} className="btn !bg-brand !text-forest">See the searches that didn&apos;t convert</Link> : undefined} /></div>}
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {stat("Spend", "spend", (n) => short(n), scope.currency, false, "#0E9384")}
            {stat("Clicks", "clicks", (n) => short(n), undefined, false, "#0E9384")}
            {stat("CTR", "ctr", (n) => `${n.toFixed(2)}%`, undefined, false, "#2ED3B7")}
            {stat("CPC", "cpc", (n) => n.toFixed(2), scope.currency, true, "#12B76A")}
            {stat("Conversions", "conversions", (n) => Math.round(n).toLocaleString("en-US"), undefined, false, "#12B76A")}
            {stat("Conv. rate", "convRate", (n) => `${n.toFixed(2)}%`, undefined, false, "#12B76A")}
          </div>
          <div className="card !p-0">
            <nav className="flex gap-1 border-b border-line px-4">
              {Object.entries(TABS).map(([k, label]) => (
                <Link key={k} href={qs(c.sp, { tab: k })} className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-3 text-[14px] ${tab === k ? "border-accent font-semibold" : "border-transparent text-muted hover:text-ink"}`}>
                  {label}{counts[k as keyof typeof counts] > 0 && <small className="rounded-full bg-bg px-1.5 text-[11px] text-muted">{counts[k as keyof typeof counts].toLocaleString("en-US")}</small>}
                </Link>
              ))}
            </nav>
            <div className="p-4">
              {tab === "keywords" && <Keywords />}
              {tab === "terms" && <Terms />}
              {tab === "placements" && <Placements />}
            </div>
          </div>
        </>
      )}
    </>
  );

  async function Keywords() {
    const rows = kw;
    const top = [...rows].sort((x, y) => y.m.spend - x.m.spend).slice(0, 12);
    const full = <DataTable currency={scope.currency} initialSort="spend" csvName="google-keywords"
      cols={[{ key: "text", label: "Keyword", sub: "campaign" }, { key: "matchType", label: "Match" }, { key: "qs", label: "QS", fmt: "dec" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "impressions", label: "Impr.", fmt: "compact" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "cpc", label: "CPC", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "convRate", label: "Conv. rate", fmt: "pct" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
      rows={rows.map((r) => ({ ...mrow(r.m), text: r.text, campaign: camps.get(r.campaignId) ?? "", matchType: r.matchType, qs: r.qs }))} />;
    if (!rows.length) return <p className="text-sm text-muted">No keywords in this view.</p>;
    return (
      <>
        <div className="overflow-x-auto">
          <table className="tbl min-w-[860px]">
            <thead><tr><th>Keyword</th><th>Match</th><th>Quality score</th><th className="num">Spend</th><th className="num">Impr.</th><th className="num">CTR</th><th className="num">CPC</th><th className="num">Conv.</th><th className="num">CPA</th></tr></thead>
            <tbody>
              {top.map((r, i) => (
                <tr key={i}>
                  <td className="!whitespace-normal"><b className="font-semibold">{r.text}</b><small className="block text-xs text-muted">{camps.get(r.campaignId) ?? ""}</small></td>
                  <td><span className="pill bg-[#EEF1EE] capitalize text-[#55625B]">{r.matchType.toLowerCase()}</span></td>
                  <td>{r.qs == null ? <span className="text-muted">—</span> : <span className="inline-flex items-center gap-1.5"><span className="flex gap-[2px]">{Array.from({ length: 10 }, (_, k) => <i key={k} className="block h-3.5 w-[5px] rounded-[1px]" style={{ background: k < Math.round(r.qs!) ? (r.qs! >= 7 ? "#12B76A" : r.qs! >= 5 ? "#F3B547" : "#F0705A") : "#E4E8E2" }} />)}</span><small className="text-xs text-muted">{Math.round(r.qs)}</small></span>}</td>
                  <td className="num">{m0(r.m.spend)}</td>
                  <td className="num">{short(r.m.impressions)}</td>
                  <td className="num">{r.m.ctr == null ? "—" : `${r.m.ctr.toFixed(1)}%`}</td>
                  <td className="num">{r.m.cpc == null ? "—" : r.m.cpc.toFixed(2)}</td>
                  <td className="num font-semibold">{Math.round(r.m.conversions).toLocaleString("en-US")}</td>
                  <td className="num">{r.m.cpa == null ? "—" : m0(r.m.cpa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details className="mt-3"><summary className="cursor-pointer text-[13px] text-accent">All {rows.length} keywords, every column, search and CSV</summary><div className="mt-2">{full}</div></details>
      </>
    );
  }

  async function Terms() {
    const rows = terms;
    const top = [...rows].sort((x, y) => y.m.spend - x.m.spend).slice(0, 12);
    const avgCpa = cur?.cpa ?? null;
    const full = <DataTable currency={scope.currency} initialSort="spend" csvName="google-search-terms"
      cols={[{ key: "term", label: "Search term", sub: "campaign", wrap: true }, { key: "keywordText", label: "Keyword" }, { key: "matchType", label: "Match" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "cpc", label: "CPC", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
      rows={rows.map((r) => ({ ...mrow(r.m), term: r.term, campaign: camps.get(r.campaignId) ?? "", keywordText: r.keywordText, matchType: r.matchType }))} />;
    if (!rows.length) return <p className="text-sm text-muted">No search terms in this view.</p>;
    const tag = (r: (typeof rows)[number]): [string, string] | null => {
      if (r.m.conversions === 0 && r.m.clicks >= 20) return ["Negative candidate", "bg-[#FDECE8] text-[#B4432F]"];
      if (r.m.conversions >= 3 && r.term.toLowerCase() !== r.keywordText.toLowerCase() && (avgCpa == null || (r.m.cpa ?? Infinity) <= avgCpa)) return ["Worth its own keyword", "bg-[#E3F7EC] text-good"];
      return null;
    };
    return (
      <>
        <p className="mb-2 text-[13px] text-muted">What people actually typed before clicking your ad.</p>
        <div className="overflow-x-auto">
          <table className="tbl min-w-[760px]">
            <thead><tr><th>Search term</th><th className="num">Clicks</th><th className="num">Spend</th><th className="num">Conv.</th><th /></tr></thead>
            <tbody>
              {top.map((r, i) => {
                const x = tag(r);
                return (
                  <tr key={i}>
                    <td className="!whitespace-normal"><b className="font-semibold">{r.term}</b><small className="block text-xs text-muted">matched &ldquo;{r.keywordText}&rdquo;</small></td>
                    <td className="num">{r.m.clicks.toLocaleString("en-US")}</td>
                    <td className="num">{m0(r.m.spend)}</td>
                    <td className="num font-semibold">{Math.round(r.m.conversions).toLocaleString("en-US")}</td>
                    <td>{x && <span className={`pill ${x[1]}`}>{x[0]}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <details className="mt-3"><summary className="cursor-pointer text-[13px] text-accent">All {rows.length} search terms, every column, search and CSV</summary><div className="mt-2">{full}</div></details>
      </>
    );
  }

  async function Placements() {
    const rows = await placementTable(scope, range);
    return <DataTable currency={scope.currency} initialSort="spend" csvName="google-placements"
      cols={[{ key: "display", label: "Placement", sub: "campaign", wrap: true }, { key: "kind", label: "Type" }, { key: "target", label: "URL / ID" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "impressions", label: "Impr.", fmt: "compact" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
      rows={rows.map((r) => ({ ...mrow(r.m), display: r.display || r.target, campaign: camps.get(r.campaignId) ?? "", kind: r.kind.replace(/_/g, " "), target: r.target }))} />;
  }
}
