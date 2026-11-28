import Link from "next/link";
import { proposeDspAction } from "@/app/actions/programmatic";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { money0 } from "@/lib/approvals";
import { pageContext, type SP } from "@/lib/page";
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
  const cur = new Map(accounts.map((a) => [a.id, a.name]));
  const accCurrency = new Map((await db.adAccount.findMany({ where: { id: { in: ids } }, select: { id: true, currency: true } })).map((a) => [a.id, a.currency]));
  const edit = canEdit(c.viewer);

  /** Spent so far against where an even spend over the flight would be today. */
  const pacing = (x: (typeof camps)[number]) => {
    if (!x.totalBudget || !x.startDate || !x.endDate) return null;
    const total = Number(x.totalBudget), span = Math.max(1, (+x.endDate - +x.startDate) / DAY + 1), gone = Math.min(span, Math.max(0, (Date.now() - +x.startDate) / DAY));
    const expected = total * (gone / span), spent = spentAll.get(x.id) ?? 0;
    return { spent, total, ratio: expected ? spent / expected : null };
  };

  return (
    <>
      <PageHeader title="Programmatic" sub="Display & Video 360 and StackAdapt — display, video, native and CTV through DSP partners (no own bidding)">
        <Filters t={c.t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={c.range} days={c.one("days")} />
      </PageHeader>
      {conns.filter((x) => x.lastError).map((x) => <div key={x.id} className="card mb-3 border-amber-200 text-sm">⚠ {PLATFORM_META[x.platform].label}: {x.lastError}</div>)}
      <div className="mb-4 flex flex-wrap gap-2">
        {DSPS.map((p) => <Link key={p} className="btn-ghost" href={`/connections#${PLATFORM_META[p].slug}`}>Connect {PLATFORM_META[p].label}</Link>)}
        {edit && canFeature(c.viewer, "programmatic.create") && accounts.some((a) => a.platform === "DV360") && <Link className="btn" href="/programmatic/new">New programmatic campaign</Link>}
      </div>
      {!accounts.length && <div className="card text-sm text-muted">No programmatic advertisers connected yet. Connect Display & Video 360 (Google login) or StackAdapt (API token) on the Ad accounts page — demo logins work too.</div>}

      {accounts.map((a) => {
        const list = camps.filter((x) => x.accountId === a.id);
        const currency = accCurrency.get(a.id) ?? c.client.reportingCurrency;
        const m = (v: unknown) => money0(Number(v ?? 0), currency);
        return (
          <div key={a.id} className="card mb-4 overflow-x-auto">
            <h2 className="mb-2 font-semibold">{PLATFORM_META[a.platform].label} · {cur.get(a.id)} <span className="text-xs font-normal text-muted">{a.company}</span></h2>
            <table className="tbl">
              <thead><tr><th>Campaign / {PLATFORM_META[a.platform].adSetLabel.toLowerCase()}</th><th>Status</th><th className="num">Spend</th><th className="num">Impr.</th><th className="num">CPM</th><th className="num">Clicks</th><th className="num">CTR</th><th className="num">Conv.</th><th className="num">Video completes</th><th>Pacing</th><th /></tr></thead>
              <tbody>
                {list.map((x) => {
                  const s = st.get(`CAMPAIGN|${x.id}`), p = pacing(x);
                  const imp = Number(s?.impressions ?? 0), spend = Number(s?.spend ?? 0);
                  return [
                    <tr key={x.id} className="font-medium">
                      <td className="!whitespace-normal"><Link className="hover:underline" href={`/campaigns/${x.id}`}>{x.name}</Link> <span className="text-xs font-normal text-muted">{x.objective}</span></td>
                      <td className="text-xs">{x.status}</td><td className="num">{m(spend)}</td><td className="num">{n0(imp)}</td><td className="num">{imp ? m((spend / imp) * 1000) : "—"}</td>
                      <td className="num">{n0(Number(s?.clicks ?? 0))}</td><td className="num">{imp ? `${((Number(s?.clicks ?? 0) / imp) * 100).toFixed(2)}%` : "—"}</td><td className="num">{n0(Number(s?.conversions ?? 0))}</td><td className="num">{n0(Number(s?.videoViews ?? 0))}</td>
                      <td className="text-xs">{p ? <span className={p.ratio != null && (p.ratio < 0.8 || p.ratio > 1.2) ? "text-bad" : "text-good"}>{m(p.spent)} of {m(p.total)}{p.ratio != null ? ` · ${Math.round(p.ratio * 100)}% of plan` : ""}</span> : <span className="text-muted">—</span>}</td>
                      <td>{edit && <form action={proposeDspAction}><input type="hidden" name="id" value={x.id} /><input type="hidden" name="level" value="CAMPAIGN" /><input type="hidden" name="kind" value={x.status === "PAUSED" ? "start" : "pause"} /><button className="text-xs text-accent hover:underline">{x.status === "PAUSED" ? "Suggest resume" : "Suggest pause"}</button></form>}</td>
                    </tr>,
                    ...sets.filter((y) => y.campaignId === x.id).map((y) => {
                      const t = st.get(`ADSET|${y.id}`), ti = Number(t?.impressions ?? 0), ts = Number(t?.spend ?? 0);
                      return (
                        <tr key={y.id} className="text-sm">
                          <td className="!whitespace-normal ps-6 text-muted">↳ {y.name}</td><td className="text-xs">{y.status}</td><td className="num">{m(ts)}</td><td className="num">{n0(ti)}</td><td className="num">{ti ? m((ts / ti) * 1000) : "—"}</td>
                          <td className="num">{n0(Number(t?.clicks ?? 0))}</td><td className="num">{ti ? `${((Number(t?.clicks ?? 0) / ti) * 100).toFixed(2)}%` : "—"}</td><td className="num">{n0(Number(t?.conversions ?? 0))}</td><td className="num">{n0(Number(t?.videoViews ?? 0))}</td><td />
                          <td>{edit && <form action={proposeDspAction}><input type="hidden" name="id" value={y.id} /><input type="hidden" name="level" value="ADSET" /><input type="hidden" name="kind" value={y.status === "PAUSED" ? "start" : "pause"} /><button className="text-xs text-accent hover:underline">{y.status === "PAUSED" ? "Suggest resume" : "Suggest pause"}</button></form>}</td>
                        </tr>
                      );
                    }),
                  ];
                })}
                {!list.length && <tr><td colSpan={11} className="text-muted">No campaigns synced yet.</td></tr>}
              </tbody>
            </table>
          </div>
        );
      })}
      <p className="text-xs text-muted">Programmatic spend, conversions and CRM outcomes also appear in Revenue (by platform and campaign) and in audiences synced to DV360. Pause / resume suggestions are applied from the To-do list; budgets are changed on the insertion order in the DSP.</p>
    </>
  );
}
