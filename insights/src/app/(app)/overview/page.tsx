import { Chart } from "@/components/chart";
import Link from "next/link";
import { donutTotalOption, stackedTrendOption } from "@/components/charts";
import { MorningBrief } from "@/components/brief";
import { Filters } from "@/components/filters";
import { KpiGrid } from "@/components/kpi";
import { PageHeader } from "@/components/shell";
import { DataTable } from "@/components/table";
import { METRIC_COLS } from "@/components/table-types";
import { pageContext, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { campaignTable, daily, splits, totals } from "@/lib/queries";
import { mrow } from "@/lib/rows";
import { compact } from "@/lib/format";
import { getLang } from "@/lib/i18n";
import { qs } from "@/lib/page";

export const metadata = { title: "Overview" };

export default async function Overview({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "overview");
  const { scope, range, prev, t } = c;
  const [cur, before, series, sp, camps] = await Promise.all([
    totals(scope, range), totals(scope, prev), daily(scope, range), splits(scope, range), campaignTable(scope, range),
  ]);
  // Spend per platform per day, for the stacked trend.
  const perPlatform = await Promise.all(sp.byPlatform.map(async (p) => ({ p: p.platform, rows: await daily(scope, range, { platform: p.platform }) })));
  const grain = c.one("g") === "w" ? "w" : c.one("g") === "m" ? "m" : "d";
  const bucket = (d: string) => {
    if (grain === "m") return d.slice(0, 7);
    if (grain === "d") return d;
    const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
    return x.toISOString().slice(0, 10);
  };
  const keys = [...new Set(series.map((d) => bucket(d.date)))];
  const sum = (rows: { date: string; spend: number; conversions: number }[], f: "spend" | "conversions") => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(bucket(r.date), (m.get(bucket(r.date)) ?? 0) + r[f]);
    return keys.map((k) => m.get(k) ?? 0);
  };
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dlabel = (d: string) => (d.length === 7 ? `${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}` : `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`);
  const nice = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const spendTotal = sp.byPlatform.reduce((x, p) => x + p.m.spend, 0);
  const ar = (await getLang()) === "ar";

  return (
    <>
      <PageHeader title={t.overview} sub={`${c.client.name} · ${nice(range.from)} → ${nice(range.to)} ${range.to.slice(0, 4)} · ${scope.currency} · compared with the previous ${days} days`}>
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} />
      </PageHeader>

      {!scope.accountIds.length ? (
        <div className="card text-sm text-muted">No ad accounts are connected and assigned to a company yet. Go to <a className="text-accent underline" href="/connections">Ad accounts</a>.</div>
      ) : (
        <div className="space-y-4">
          <MorningBrief v={c.viewer} clientId={c.client.id} timezone={c.client.timezone} currency={scope.currency} accountIds={scope.accountIds} ar={ar} />
          <KpiGrid cur={cur} prev={before} series={series} currency={scope.currency} t={t} keys={["spend", "impressions", "clicks", "ctr", "cpc", "cpm", "conversions", "leads", "cpl", "cpa", "roas", "reach"]} />

          <div className="grid gap-3.5 lg:grid-cols-[2fr_1fr]">
            <div className="card !px-[18px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-semibold">Trend · spend by platform and conversions</h3>
                <div className="seg">
                  {([["d", "Daily"], ["w", "Weekly"], ["m", "Monthly"]] as const).map(([k, l]) => (
                    <Link key={k} scroll={false} href={qs(c.sp, { g: k === "d" ? undefined : k })} className={grain === k ? "on" : ""}>{l}</Link>
                  ))}
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-x-3.5 gap-y-1 text-xs text-muted">
                {sp.byPlatform.map((p) => <span key={p.platform} className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px]" style={{ background: PLATFORM_META[p.platform].color }} />{PLATFORM_META[p.platform].label}</span>)}
                <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-full bg-ink" />{t.conversions}</span>
              </div>
              <Chart height={260} option={stackedTrendOption(keys.map(dlabel),
                perPlatform.map((x) => ({ name: PLATFORM_META[x.p].label, color: PLATFORM_META[x.p].color, data: sum(x.rows, "spend") })),
                { name: t.conversions, data: sum(series, "conversions") })} />
            </div>
            <div className="card !px-[18px]">
              <div className="flex items-center justify-between"><h3 className="text-[14.5px] font-semibold">{t.spend} · {t.byPlatform.toLowerCase()}</h3><span className="text-xs text-muted">{scope.currency}</span></div>
              <Chart height={200} className="mt-3" option={donutTotalOption(sp.byPlatform.map((p) => ({ name: PLATFORM_META[p.platform].label, value: p.m.spend, color: PLATFORM_META[p.platform].color })), new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(spendTotal), "total spend")} />
              <div className="mt-3 grid gap-[7px]">
                {sp.byPlatform.map((p) => (
                  <div key={p.platform} className="grid grid-cols-[10px_1fr_auto_40px] items-center gap-2.5 text-[12.5px]">
                    <i className="h-2.5 w-2.5 rounded-[3px]" style={{ background: PLATFORM_META[p.platform].color }} />
                    <span className="truncate">{PLATFORM_META[p.platform].label}</span>
                    <b className="tabular-nums">{compact(p.m.spend)}</b>
                    <em className="text-end not-italic text-muted">{spendTotal ? Math.round((p.m.spend / spendTotal) * 100) : 0}%</em>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="card">
            <h2 className="mb-2 text-sm font-semibold">{t.byPlatform}</h2>
            <DataTable search={false} currency={scope.currency} initialSort="spend" cols={[{ key: "name", label: t.platform, href: "href" }, ...METRIC_COLS]}
              rows={sp.byPlatform.map((p) => ({ name: PLATFORM_META[p.platform].label, href: `/performance?platform=${PLATFORM_META[p.platform].slug}&days=${c.one("days")}`, ...mrow(p.m) }))} />
          </div>

          {c.companies.length > 1 && (
            <div className="card">
              <h2 className="mb-2 text-sm font-semibold">{t.byCompany}</h2>
              <DataTable search={false} currency={scope.currency} initialSort="spend" cols={[{ key: "name", label: t.company, href: "href" }, ...METRIC_COLS]}
                rows={sp.byCompany.map((x) => ({ name: x.name, href: `/overview?company=${x.id}&days=${c.one("days")}`, ...mrow(x.m) }))} />
            </div>
          )}

          <div className="card">
            <h2 className="mb-2 text-sm font-semibold">{t.topCampaigns}</h2>
            <DataTable currency={scope.currency} initialSort="spend" limit={10} csvName="top-campaigns"
              cols={[{ key: "name", label: t.campaign, href: "href", sub: "sub", wrap: true }, ...METRIC_COLS]}
              rows={camps.filter((x) => x.m.impressions > 0).map((x) => ({ name: x.name, sub: `${PLATFORM_META[x.platform].label} · ${x.account.company?.name ?? ""}`, href: `/campaigns/${x.id}?days=${c.one("days")}`, ...mrow(x.m) }))} />
          </div>
        </div>
      )}
    </>
  );
}
