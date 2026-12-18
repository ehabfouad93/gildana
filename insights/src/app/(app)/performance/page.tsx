import Link from "next/link";
import { Chart } from "@/components/chart";
import { lineOption } from "@/components/charts";
import { BreakdownSync } from "@/components/breakdown-sync";
import { Filters } from "@/components/filters";
import { KpiGrid, METRIC_LABEL, type MetricKey } from "@/components/kpi";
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

  return (
    <>
      <PageHeader title={t.performance} sub={`${range.from} → ${range.to}`}>
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} extra={{ metric, dim }} />
      </PageHeader>
      <div className="space-y-4">
        <KpiGrid cur={cur} prev={before} series={series} currency={scope.currency} t={t} keys={["spend", "impressions", "reach", "frequency", "clicks", "ctr", "cpc", "cpm", "conversions", "convRate", "cpa", "roas"]} />

        <div className="card">
          <div className="mb-2 flex flex-wrap gap-1">
            {CHART_METRICS.map((m) => (
              <Link key={m} href={qs(c.sp, { metric: m })} className={`pill ${m === metric ? "bg-accent text-white" : "bg-bg text-muted hover:text-ink"}`}>{labels[m]}</Link>
            ))}
          </div>
          <Chart option={lineOption(series.map((d) => d.date), [
            { name: `${labels[metric]} (current)`, data: series.map((d) => d[metric] as number | null), color: "#12B76A" },
            { name: `${labels[metric]} (previous period)`, data: prevSeries.map((d) => d[metric] as number | null), color: "#B8C4BD" },
          ])} />
        </div>

        {canFeature(c.viewer, "performance.breakdown") && (
        <div className="card">
          <div className="mb-2 flex flex-wrap items-center gap-1">
            <h2 className="me-2 text-sm font-semibold">Audience breakdown</h2>
            {DIMS.map((d) => (
              <Link key={d} href={qs(c.sp, { dim: d })} className={`pill ${d === dim ? "bg-accent text-white" : "bg-bg text-muted hover:text-ink"}`}>{DIM_LABEL[d]}</Link>
            ))}
          </div>
          {canFeature(c.viewer, "general.sync_breakdowns") && <BreakdownSync accountIds={scope.accountIds} module="performance" path="/performance" />}
          {scope.entity && scope.entity.level !== "CAMPAIGN" && (
            <p className="mb-2 text-xs text-muted">
              {scope.entity.level === "AD" ? "Meta's breakdowns are stored per ad set, so this shows the whole ad set of the selected ad. " : ""}
              Ad-set breakdowns are filled in by the full refresh — if this is empty, press “Sync breakdowns now”.
            </p>
          )}
          <DataTable search={false} currency={scope.currency} initialSort={dim === "hour" ? "bucket" : "spend"}
            cols={[{ key: "bucket", label: DIM_LABEL[dim] }, ...METRIC_COLS]} rows={bd.map((r) => ({ ...mrow(r.m), bucket: r.value }))} />
        </div>
        )}

        <div className="card">
          <h2 className="mb-2 text-sm font-semibold">{t.byAccount}</h2>
          <DataTable currency={scope.currency} initialSort="spend" csvName="performance-by-account"
            cols={[{ key: "name", label: t.account, sub: "sub" }, { key: "company", label: t.company }, ...METRIC_COLS]}
            rows={sp.byAccount.map((a) => ({ name: a.name, sub: PLATFORM_META[a.platform].label, company: a.company, ...mrow(a.m) }))} />
        </div>

        {canFeature(c.viewer, "campaigns.tags") && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="card">
              <h2 className="mb-2 text-sm font-semibold">By funnel stage</h2>
              <DataTable search={false} currency={scope.currency} initialSort="spend"
                cols={[{ key: "name", label: "Stage", href: "href", sub: "sub" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "leads", label: "Leads", fmt: "num" }, { key: "cpl", label: "CPL", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "roas", label: "ROAS", fmt: "ratio" }]}
                rows={stages.map((s) => ({ name: s.label, href: qs(c.sp, { stage: s.stage, camp: undefined, set: undefined, ad: undefined }), sub: `${s.adSets} ad sets`, ...mrow(s.m) }))} />
              <p className="mt-2 text-xs text-muted">Detected from each ad set&apos;s audiences (new people, engagers, visitors, customers); change it per ad set on the campaign&apos;s Targeting tab.</p>
            </div>
            <div className="card">
              <h2 className="mb-2 text-sm font-semibold">By tag</h2>
              {byTag.length ? (
                <DataTable search={false} currency={scope.currency} initialSort="spend"
                  cols={[{ key: "name", label: "Tag", href: "href", sub: "sub" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "leads", label: "Leads", fmt: "num" }, { key: "cpl", label: "CPL", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "roas", label: "ROAS", fmt: "ratio" }]}
                  rows={byTag.map((x) => ({ name: x.name, href: qs(c.sp, { tag: x.id, camp: undefined, set: undefined, ad: undefined }), sub: `${x.campaigns} campaigns`, ...mrow(x.m) }))} />
              ) : <p className="text-sm text-muted">No tagged campaigns in this view. Create tags on the <Link className="text-accent underline" href="/campaigns">Campaigns</Link> page and tick them on a campaign.</p>}
            </div>
          </div>
        )}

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
