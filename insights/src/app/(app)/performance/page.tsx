import Link from "next/link";
import { Chart } from "@/components/chart";
import { compareOption } from "@/components/charts";
import { Panel, dayLabel, rangeLabel, short } from "@/components/bits";
import { LOWER_IS_BETTER, delta } from "@/lib/metrics";
import { BreakdownSync } from "@/components/breakdown-sync";
import { Filters } from "@/components/filters";
import { KpiGrid, METRIC_LABEL, fmtMetric, type MetricKey } from "@/components/kpi";
import { PageHeader } from "@/components/shell";
import { DataTable } from "@/components/table";
import { METRIC_COLS } from "@/components/table-types";
import { DIM_LABEL } from "@/lib/labels";
import { pageContext, qs, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { breakdown, campaignTable, daily, splits, stageTable, tagTable, totals } from "@/lib/queries";
import { mrow } from "@/lib/rows";
import { canFeature } from "@/lib/tenancy";

export const metadata = { title: "Performance" };

const CHART_METRICS: MetricKey[] = ["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "conversions", "leads", "cpl", "cpa", "roas"];
const DIMS = ["age", "gender", "country", "device", "placement", "hour"];

export default async function Performance({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "performance");
  const { scope, range, prev, t } = c;
  const metric = (CHART_METRICS.includes(c.one("metric") as MetricKey) ? c.one("metric") : "cpl") as MetricKey;
  const dim = DIMS.includes(c.one("dim")) ? c.one("dim") : "age";
  const labels = METRIC_LABEL(t);

  const [cur, before, series, prevSeries, sp, camps, bd, stages, byTag] = await Promise.all([
    totals(scope, range), totals(scope, prev), daily(scope, range), daily(scope, prev), splits(scope, range),
    campaignTable(scope, range, { platform: c.platform }), breakdown(scope, range, dim),
    stageTable(scope, range), tagTable(scope, range, c.client.id),
  ]);

  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const useLeads = cur.leads > 0;
  const res = (m: { leads: number; conversions: number }) => (useLeads ? m.leads : m.conversions);
  const costOf = (m: { spend: number; leads: number; conversions: number }) => (res(m) > 0 ? m.spend / res(m) : null);
  const unitL = useLeads ? "leads" : "conversions";
  const costL = useLeads ? "Cost / lead" : "Cost / conv.";
  const d = delta(cur[metric] as number | null, before[metric] as number | null);
  const good = d == null ? null : LOWER_IS_BETTER.has(metric) ? d < 0 : d > 0;
  // Breakdown: shares of results, cost per result, and a one-line reading of it.
  const bdRes = bd.reduce((x, r) => x + res(r.m), 0);
  const bdAvg = bdRes ? bd.reduce((x, r) => x + r.m.spend, 0) / bdRes : null;
  const ranked = bd.filter((r) => res(r.m) > 0).sort((x, y) => (costOf(x.m) ?? 0) - (costOf(y.m) ?? 0));
  const best = [...bd].sort((x, y) => res(y.m) - res(x.m)).slice(0, 2);
  const worst = ranked.length > 2 ? ranked[ranked.length - 1] : null;
  const insight = bdRes && best.length
    ? `${best.map((b) => b.value).join(" and ")} bring ${Math.round((best.reduce((x, b) => x + res(b.m), 0) / bdRes) * 100)}% of ${unitL}${bdAvg ? ` at ${Math.round(Math.max(...best.map((b) => costOf(b.m) ?? 0))).toLocaleString("en-US")} ${scope.currency} or less each` : ""}.${worst && bdAvg && (costOf(worst.m) ?? 0) > bdAvg * 1.8 ? ` ${worst.value} costs ${((costOf(worst.m) ?? 0) / bdAvg).toFixed(1)}× the average.` : ""}`
    : "";
  const STAGE_SUB: Record<string, [string, string]> = { prospecting: ["New people", "#12B76A"], reengagement: ["Engagers", "#0E9384"], retargeting: ["Site visitors", "#2ED3B7"], retention: ["Customers", "#3B9EEB"] };
  const n0 = (v: number | null) => (v == null ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: v < 100 ? 2 : 0 }));

  return (
    <>
      <PageHeader title={t.performance} sub={`${rangeLabel(range)} · compared with the previous ${days} days`}>
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} extra={{ metric, dim }} />
      </PageHeader>
      <div className="space-y-4">
        <KpiGrid cur={cur} prev={before} series={series} currency={scope.currency} t={t} keys={["spend", "impressions", "reach", "frequency", "clicks", "ctr", "cpc", "cpm", "conversions", "convRate", "cpa", "roas"]} />

        <div className="card !px-5">
          <div className="flex flex-wrap gap-1.5">
            {CHART_METRICS.map((m) => (
              <Link key={m} scroll={false} href={qs(c.sp, { metric: m })} className={`chip !py-[5px] ${m === metric ? "chip-on" : ""}`}>{labels[m]}</Link>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <b className="text-[28px] font-semibold tracking-tight tabular-nums">{fmtMetric(metric, cur[metric] as number | null, scope.currency)}</b>
              {d != null && <span className={`rounded-full px-2 py-0.5 text-[12px] font-bold ${good ? "bg-[#E3F7EC] text-good" : "bg-[#FDECE8] text-[#B4432F]"}`}>{d > 0 ? "+" : "−"}{Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}% vs previous {days} days</span>}
            </div>
            <div className="flex gap-4 text-xs text-muted">
              <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-brand" />This period</span>
              <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#A9B4AE]" />Previous {days} days</span>
            </div>
          </div>
          <Chart height={260} className="mt-2" option={compareOption(series.map((x) => dayLabel(x.date)), series.map((x) => x[metric] as number | null), prevSeries.map((x) => x[metric] as number | null), ["This period", "Previous period"])} />
        </div>

        {canFeature(c.viewer, "performance.breakdown") && (
          <div className="card !px-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold">Audience breakdown</h3>
                {insight && <p className="mt-0.5 text-[13px] text-muted">{insight}</p>}
              </div>
              {canFeature(c.viewer, "general.sync_breakdowns") && <BreakdownSync accountIds={scope.accountIds} module="performance" path="/performance" />}
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {DIMS.map((x) => <Link key={x} scroll={false} href={qs(c.sp, { dim: x })} className={`chip !py-[5px] ${x === dim ? "chip-on" : ""}`}>{DIM_LABEL[x]}</Link>)}
            </div>
            {scope.entity && scope.entity.level !== "CAMPAIGN" && (
              <p className="mt-2 text-xs text-muted">
                {scope.entity.level === "AD" ? "Meta's breakdowns are stored per ad set, so this shows the whole ad set of the selected ad. " : ""}
                Ad-set breakdowns are filled in by the full refresh — if this is empty, press “Sync breakdowns now”.
              </p>
            )}
            <div className="mt-2 overflow-x-auto">
              <table className="tbl min-w-[760px]">
                <thead><tr><th>{DIM_LABEL[dim]}</th><th className="num">{t.spendLabel}</th><th className="num">CTR</th><th className="num">{useLeads ? "Leads" : "Conv."}</th><th className="num">{costL}</th><th>Share of {unitL}</th></tr></thead>
                <tbody>
                  {(dim === "hour" ? [...bd].sort((x, y) => Number(x.value) - Number(y.value)) : bd).map((r) => {
                    const cost = costOf(r.m), ratio = cost != null && bdAvg ? cost / bdAvg : null, share = bdRes ? res(r.m) / bdRes : 0;
                    return (
                      <tr key={r.value}>
                        <td className="font-semibold">{r.value}</td>
                        <td className="num">{short(r.m.spend)}</td>
                        <td className="num">{r.m.ctr == null ? "—" : `${r.m.ctr.toFixed(2)}%`}</td>
                        <td className="num font-semibold">{res(r.m).toLocaleString("en-US")}</td>
                        <td className="num"><span className="inline-flex items-center gap-2">{n0(cost)}<span className="block h-1.5 w-20 overflow-hidden rounded-full bg-[#EEF1EC]">{ratio != null && <i className="block h-full rounded-full" style={{ width: `${Math.min(100, ratio * 40)}%`, background: ratio <= 1 ? "#12B76A" : ratio < 1.6 ? "#F3B547" : "#F0705A" }} />}</span></span></td>
                        <td><span className="inline-flex items-center gap-2.5"><span className="block h-1.5 w-44 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(1, share * 100 * (100 / Math.max(1, Math.max(...bd.map((x) => (bdRes ? (res(x.m) / bdRes) * 100 : 0))))))}%` }} /></span><small className="text-xs text-muted">{Math.round(share * 100)}%</small></span></td>
                      </tr>
                    );
                  })}
                  {!bd.length && <tr><td colSpan={6} className="py-8 text-center text-sm text-muted">No breakdown for this view yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {canFeature(c.viewer, "campaigns.tags") && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={<>By funnel stage<small className="mt-0.5 block text-[13px] font-normal text-muted">Detected from each ad set&apos;s audiences. Change it on a campaign&apos;s Targeting tab.</small></>}>
              <table className="tbl">
                <thead><tr><th>Stage</th><th className="num">{t.spendLabel}</th><th className="num">{useLeads ? "Leads" : "Conv."}</th><th className="num">{costL}</th></tr></thead>
                <tbody>
                  {stages.map((x) => (
                    <tr key={x.stage}>
                      <td><Link href={qs(c.sp, { stage: x.stage, camp: undefined, set: undefined, ad: undefined })} className="flex items-center gap-1.5 font-semibold hover:underline"><i className="h-2 w-2 rounded-[3px]" style={{ background: STAGE_SUB[x.stage]?.[1] }} />{STAGE_SUB[x.stage]?.[0] ?? x.label}</Link><small className="text-xs text-muted">{x.label} · {x.adSets} ad sets</small></td>
                      <td className="num">{short(x.m.spend)}</td>
                      <td className="num font-semibold">{res(x.m).toLocaleString("en-US")}</td>
                      <td className="num">{n0(costOf(x.m))}</td>
                    </tr>
                  ))}
                  {!stages.length && <tr><td colSpan={4} className="py-6 text-center text-sm text-muted">No ad sets in this view.</td></tr>}
                </tbody>
              </table>
            </Panel>
            <Panel title={<>By tag<small className="mt-0.5 block text-[13px] font-normal text-muted">Your own groups of campaigns, compared side by side.</small></>}>
              {byTag.length ? (
                <table className="tbl">
                  <thead><tr><th>Tag</th><th className="num">{t.spendLabel}</th><th className="num">{useLeads ? "Leads" : "Conv."}</th><th className="num">{costL}</th></tr></thead>
                  <tbody>
                    {byTag.map((x) => (
                      <tr key={x.id}>
                        <td><Link href={qs(c.sp, { tag: x.id, camp: undefined, set: undefined, ad: undefined })} className="flex items-center gap-1.5 font-semibold hover:underline"><i className="h-2 w-2 rounded-[3px]" style={{ background: x.color }} />{x.name}</Link><small className="text-xs text-muted">{x.campaigns} campaigns</small></td>
                        <td className="num">{short(x.m.spend)}</td>
                        <td className="num font-semibold">{res(x.m).toLocaleString("en-US")}</td>
                        <td className="num">{n0(costOf(x.m))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="text-sm text-muted">No tagged campaigns in this view. Create tags on the <Link className="text-accent underline" href="/campaigns">Campaigns</Link> page and tick them on a campaign.</p>}
            </Panel>
          </div>
        )}

        <Panel title={t.byAccount}>
          <div className="overflow-x-auto">
            <table className="tbl min-w-[860px]">
              <thead><tr><th>{t.account}</th><th>{t.company}</th><th className="num">{t.spendLabel}</th><th className="num">Impr.</th><th className="num">CTR</th><th className="num">{useLeads ? "Leads" : "Conv."}</th><th className="num">{costL}</th><th className="num">ROAS</th></tr></thead>
              <tbody>
                {sp.byAccount.map((a) => (
                  <tr key={a.id}>
                    <td><span className="flex items-center gap-1.5 font-semibold"><i className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: PLATFORM_META[a.platform].color }} />{a.name}</span><small className="text-xs text-muted">{PLATFORM_META[a.platform].label}</small></td>
                    <td>{a.company}</td>
                    <td className="num">{short(a.m.spend)}</td>
                    <td className="num">{short(a.m.impressions)}</td>
                    <td className="num">{a.m.ctr == null ? "—" : `${a.m.ctr.toFixed(2)}%`}</td>
                    <td className="num font-semibold">{res(a.m).toLocaleString("en-US")}</td>
                    <td className="num">{n0(costOf(a.m))}</td>
                    <td className="num font-semibold">{a.m.roas == null ? "—" : `${a.m.roas.toFixed(1)}×`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">{t.campaigns}</h2>
          <DataTable currency={scope.currency} initialSort="spend" csvName="performance-by-campaign"
            cols={[{ key: "name", label: t.campaign, href: "href", sub: "sub", wrap: true }, { key: "status", label: t.status }, ...METRIC_COLS]}
            rows={camps.map((x) => ({ name: x.name, href: `/campaigns/${x.id}${qs({ days: c.one("days") })}`, sub: `${PLATFORM_META[x.platform].label} · ${x.account.name}`, status: x.status, ...mrow(x.m) }))} />
        </div>
      </div>
    </>
  );
}
