import Link from "next/link";
import { proposeDspAction } from "@/app/actions/programmatic";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { money0 } from "@/lib/approvals";
import { pageContext, qs, type SP } from "@/lib/page";
import { daily, totals } from "@/lib/queries";
import { Chart } from "@/components/chart";
import { stackedTrendOption } from "@/components/charts";
import { StatCard, dayLabel, short } from "@/components/bits";
import { delta } from "@/lib/metrics";
import { DSPS, PLATFORM_META } from "@/lib/platforms";
import { canEdit, canFeature } from "@/lib/tenancy";

export const metadata = { title: "Programmatic" };

const DAY = 86_400_000;
const n0 = (n: number) => Math.round(n).toLocaleString();

/**
 * Programmatic buying through DSP partners (Display & Video 360, StackAdapt):
 * campaigns and line items with budget, pacing and results. Changes go through
 * the To-do list; new campaigns are created paused.
 */
export default async function Programmatic({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "programmatic");
  const accounts = c.accounts.filter((a) => DSPS.includes(a.platform));
  const ids = accounts.map((a) => a.id).filter((id) => c.scope.accountIds.includes(id));
  const from = new Date(`${c.range.from}T00:00:00Z`), to = new Date(`${c.range.to}T23:59:59Z`);
  const [camps, sets, stats, life, conns] = await Promise.all([
    db.campaign.findMany({ where: { accountId: { in: ids } }, orderBy: { name: "asc" }, select: { id: true, name: true, status: true, objective: true, totalBudget: true, startDate: true, endDate: true, accountId: true, platform: true } }),
    db.adSet.findMany({ where: { accountId: { in: ids } }, orderBy: { name: "asc" }, select: { id: true, name: true, status: true, campaignId: true, optimizationGoal: true } }),
    db.statDaily.groupBy({ by: ["entityId", "level"], where: { accountId: { in: ids }, level: { in: ["CAMPAIGN", "ADSET"] }, date: { gte: from, lte: to } }, _sum: { spend: true, impressions: true, clicks: true, conversions: true, videoViews: true } }),
    db.statDaily.groupBy({ by: ["entityId"], where: { accountId: { in: ids }, level: "CAMPAIGN" }, _sum: { spend: true } }),
    db.adConnection.findMany({ where: { clientId: c.client.id, platform: { in: DSPS } }, select: { id: true, platform: true, lastError: true, isDemo: true, label: true } }),
  ]);
  const st = new Map(stats.map((s) => [`${s.level}|${s.entityId}`, s._sum]));
  const spentAll = new Map(life.map((s) => [s.entityId, Number(s._sum.spend ?? 0)]));
  const accName = new Map(accounts.map((a) => [a.id, a.name]));
  const accCurrency = new Map((await db.adAccount.findMany({ where: { id: { in: ids } }, select: { id: true, currency: true } })).map((a) => [a.id, a.currency]));
  const edit = canEdit(c.viewer);

  /** Spent so far against where an even spend over the flight would be today. */
  const pacing = (x: (typeof camps)[number]) => {
    if (!x.totalBudget || !x.startDate || !x.endDate) return null;
    const total = Number(x.totalBudget), span = Math.max(1, (+x.endDate - +x.startDate) / DAY + 1), gone = Math.min(span, Math.max(0, (Date.now() - +x.startDate) / DAY));
    const expected = total * (gone / span), spent = spentAll.get(x.id) ?? 0;
    return { spent, total, ratio: expected ? spent / expected : null };
  };

  const dscope = { ...c.scope, accountIds: ids };
  const [cur, before, series, perPlat] = ids.length ? await Promise.all([
    totals(dscope, c.range), totals(dscope, c.prev), daily(dscope, c.range),
    Promise.all(DSPS.map(async (p) => ({ p, rows: await daily(dscope, c.range, { platform: p }) }))),
  ]) : [null, null, [], []];
  const rc = c.scope.currency;
  const stat = (label: string, v: number | null | undefined, p: number | null | undefined, fmt: (n: number) => string, spark: (number | null)[], color: string, unit?: string, invert = false, flat = false) => {
    const d = delta(v ?? null, p ?? null), good = d == null ? null : invert ? d < 0 : d > 0;
    return <StatCard label={label} value={v == null ? "—" : fmt(v)} unit={unit} spark={spark} color={color} pill={d == null ? undefined : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}%`} tone={flat || good == null ? "flat" : good ? "good" : "bad"} />;
  };
  // Line items by kind, read from the name the DSP gives them ("Display – …", "Video – …").
  const KINDS = ["CTV", "Display", "Video", "Native", "Audio"];
  const kindOf = (name: string) => KINDS.find((k) => name.toLowerCase().startsWith(k.toLowerCase())) ?? "Other";
  const byKind = new Map<string, { imp: number; clicks: number; spend: number; views: number }>();
  for (const y of sets) {
    const t = st.get(`ADSET|${y.id}`); if (!t) continue;
    const k = byKind.get(kindOf(y.name)) ?? { imp: 0, clicks: 0, spend: 0, views: 0 };
    k.imp += Number(t.impressions ?? 0); k.clicks += Number(t.clicks ?? 0); k.spend += Number(t.spend ?? 0); k.views += Number(t.videoViews ?? 0);
    byKind.set(kindOf(y.name), k);
  }
  const kinds = [...byKind.entries()].sort((x, y) => y[1].imp - x[1].imp);
  const KCOL: Record<string, string> = { CTV: "#2ED3B7", Display: "#F3B547", Video: "#0E9384", Native: "#3B9EEB", Audio: "#8ACB1F", Other: "#A9B4AE" };
  const bestCtr = kinds.filter(([, k]) => k.imp > 10000).sort((x, y) => y[1].clicks / y[1].imp - x[1].clicks / x[1].imp)[0];
  const open = c.one("open");
  const labels = series.map((x) => dayLabel(x.date));

  return (
    <>
      <PageHeader title="Programmatic" sub="Display & Video 360 and StackAdapt: display, video, native and CTV through DSP partners">
        {edit && canFeature(c.viewer, "programmatic.create") && accounts.some((a) => a.platform === "DV360") && <Link className="btn" href="/programmatic/new">+ New programmatic campaign</Link>}
        <Filters t={c.t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={c.range} days={c.one("days")} />
      </PageHeader>
      {conns.filter((x) => x.lastError).map((x) => <div key={x.id} className="card mb-3 border-amber-200 text-sm">⚠ {PLATFORM_META[x.platform].label}: {x.lastError}</div>)}
      {!accounts.length && (
        <div className="card text-sm text-muted">
          No programmatic advertisers connected yet. Connect Display & Video 360 (Google login) or StackAdapt (API token) — demo logins work too.
          <div className="mt-3 flex flex-wrap gap-2">{DSPS.map((p) => <Link key={p} className="btn-ghost" href={`/connections#${PLATFORM_META[p].slug}`}>Connect {PLATFORM_META[p].label}</Link>)}</div>
        </div>
      )}

      {cur && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {stat("Spend", cur.spend, before?.spend, short, series.map((x) => x.spend), "#F3B547", rc, false, true)}
            {stat("Impressions", cur.impressions, before?.impressions, short, series.map((x) => x.impressions), "#F3B547")}
            {stat("CPM", cur.cpm, before?.cpm, (n) => n.toFixed(2), series.map((x) => x.cpm), "#2ED3B7", rc, true)}
            {stat("Clicks", cur.clicks, before?.clicks, short, series.map((x) => x.clicks), "#12B76A")}
            {stat("CTR", cur.ctr, before?.ctr, (n) => `${n.toFixed(2)}%`, series.map((x) => x.ctr), "#3B9EEB")}
            {stat("Video completes", cur.videoViews, before?.videoViews, short, series.map((x) => x.videoViews), "#0E9384")}
          </div>
          <div className="mb-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
            <div className="card !px-5">
              <h3 className="text-[15px] font-semibold">Impressions by partner, and clicks</h3>
              <Chart height={280} className="mt-2" option={stackedTrendOption(labels, perPlat.filter((x) => x.rows.length).map((x) => ({ name: PLATFORM_META[x.p].label, color: PLATFORM_META[x.p].color, data: series.map((d) => x.rows.find((r) => r.date === d.date)?.impressions ?? 0) })), { name: "Clicks", data: series.map((d) => d.clicks) })} />
            </div>
            <div className="card !px-5">
              <h3 className="text-[15px] font-semibold">By line-item type</h3>
              <p className="mb-3 text-[13px] text-muted">{bestCtr ? `${bestCtr[0]} gets the most clicks per view.` : "Read from each line item's name."}</p>
              <div className="grid gap-2.5">
                {kinds.map(([name, k]) => (
                  <div key={name} className="grid grid-cols-[5rem_1fr_auto] items-center gap-3 text-[13.5px]">
                    <span>{name}</span>
                    <span className="block h-2 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${(k.imp / Math.max(1, kinds[0][1].imp)) * 100}%`, background: KCOL[name] }} /></span>
                    <b className="whitespace-nowrap tabular-nums">{short(k.imp)}<span className="font-normal text-muted"> · {k.imp ? `${((k.clicks / k.imp) * 100).toFixed(2)}%` : "—"}</span></b>
                  </div>
                ))}
                {!kinds.length && <p className="text-sm text-muted">No line-item delivery in this period.</p>}
              </div>
              {kinds.length > 0 && <p className="mt-3 text-xs text-muted">impressions · click rate</p>}
            </div>
          </div>
        </>
      )}

      {accounts.length > 0 && (
        <div className="card !px-5">
          <h3 className="text-[15px] font-semibold">Campaigns</h3>
          <p className="text-[13px] text-muted">Open a campaign to see its line items. Pause and resume go through To-do; budgets are changed in the DSP.</p>
          <div className="mt-2 overflow-x-auto">
            <table className="tbl min-w-[980px]">
              <thead><tr><th>Campaign</th><th>Status</th><th className="num">Spend</th><th className="num">Impr.</th><th className="num">CPM</th><th className="num">CTR</th><th className="num">Video completes</th><th>Pacing</th><th /></tr></thead>
              <tbody>
                {camps.map((x) => {
                  const s = st.get(`CAMPAIGN|${x.id}`), p = pacing(x);
                  const imp = Number(s?.impressions ?? 0), spend = Number(s?.spend ?? 0);
                  const currency = accCurrency.get(x.accountId) ?? c.client.reportingCurrency;
                  const m = (v: unknown) => money0(Number(v ?? 0), currency);
                  const kids = sets.filter((y) => y.campaignId === x.id);
                  const isOpen = open === x.id;
                  const btn = (id: string, level: string, status: string) => edit && <form action={proposeDspAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="level" value={level} /><input type="hidden" name="kind" value={status === "PAUSED" ? "start" : "pause"} /><button className="text-xs font-semibold text-accent hover:underline">{status === "PAUSED" ? "Suggest resume" : "Suggest pause"}</button></form>;
                  return [
                    <tr key={x.id}>
                      <td className="!whitespace-normal">
                        <Link className="flex items-center gap-1.5 font-semibold hover:underline" href={`/campaigns/${x.id}`}><i className="h-2 w-2 shrink-0 rounded-[3px]" style={{ background: PLATFORM_META[x.platform].color }} />{x.name}</Link>
                        <small className="text-xs text-muted">{PLATFORM_META[x.platform].label} · {accName.get(x.accountId)}{kids.length ? <> · <Link scroll={false} className="text-accent hover:underline" href={qs(c.sp, { open: isOpen ? undefined : x.id })}>{isOpen ? "hide" : `${kids.length} ${PLATFORM_META[x.platform].adSetLabel.toLowerCase().replace(/s$/, "")}${kids.length === 1 ? "" : "s"}`}</Link></> : null}</small>
                      </td>
                      <td><span className={`pill ${x.status === "ACTIVE" ? "bg-[#E3F7EC] text-good" : "bg-[#EEF1EE] text-[#55625B]"}`}>{x.status === "ACTIVE" ? "Active" : "Paused"}</span></td>
                      <td className="num">{m(spend)}</td><td className="num">{short(imp)}</td><td className="num">{imp ? m((spend / imp) * 1000) : "—"}</td>
                      <td className="num">{imp ? `${((Number(s?.clicks ?? 0) / imp) * 100).toFixed(2)}%` : "—"}</td><td className="num">{n0(Number(s?.videoViews ?? 0))}</td>
                      <td>{p ? <span className="flex items-center gap-2 text-xs" title={`${m(p.spent)} of ${m(p.total)}`}><span className="block h-1.5 w-20 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${Math.min(100, (p.spent / p.total) * 100)}%`, background: p.ratio != null && (p.ratio < 0.8 || p.ratio > 1.2) ? "#F0705A" : "#12B76A" }} /></span>{p.ratio != null ? `${Math.round(p.ratio * 100)}% of plan` : ""}</span> : <span className="text-muted">—</span>}</td>
                      <td>{btn(x.id, "CAMPAIGN", x.status)}</td>
                    </tr>,
                    ...(isOpen ? kids.map((y) => {
                      const t = st.get(`ADSET|${y.id}`), ti = Number(t?.impressions ?? 0), ts = Number(t?.spend ?? 0);
                      return (
                        <tr key={y.id} className="bg-bg/60 text-sm">
                          <td className="!whitespace-normal ps-7 text-muted">↳ {y.name}</td><td className="text-xs">{y.status === "ACTIVE" ? "Active" : "Paused"}</td><td className="num">{m(ts)}</td><td className="num">{short(ti)}</td><td className="num">{ti ? m((ts / ti) * 1000) : "—"}</td>
                          <td className="num">{ti ? `${((Number(t?.clicks ?? 0) / ti) * 100).toFixed(2)}%` : "—"}</td><td className="num">{n0(Number(t?.videoViews ?? 0))}</td><td />
                          <td>{btn(y.id, "ADSET", y.status)}</td>
                        </tr>
                      );
                    }) : []),
                  ];
                })}
                {!camps.length && <tr><td colSpan={9} className="text-muted">No campaigns synced yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-muted">Programmatic spend, conversions and CRM outcomes also appear in Revenue (by platform and campaign) and in audiences synced to DV360.</p>
    </>
  );
}
