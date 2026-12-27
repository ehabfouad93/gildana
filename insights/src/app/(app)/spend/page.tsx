import Link from "next/link";
import { Chart } from "@/components/chart";
import { stackedTrendOption } from "@/components/charts";
import { BarList, Panel, Pill, ShareBar, StatCard, dayLabel, rangeLabel, short } from "@/components/bits";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { Story } from "@/components/story";
import { db } from "@/lib/db";
import { delta } from "@/lib/metrics";
import { convert, fxTable } from "@/lib/fx";
import { pageContext, type SP } from "@/lib/page";
import { PLATFORMS, PLATFORM_META } from "@/lib/platforms";
import { campaignTable, daily, splits, totals } from "@/lib/queries";
import { canUse, companyIdWhere } from "@/lib/tenancy";

export const metadata = { title: "Spend" };

export default async function SpendPage({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "spend");
  const { scope, range, prev, t } = c;
  const cur$ = scope.currency;

  // This calendar month so far, for pacing against the planned budgets.
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const dim = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).getUTCDate();
  const dayOfMonth = +today.slice(8, 10);
  const monthName = new Date(`${monthStart}T00:00:00Z`).toLocaleString("en-US", { month: "long", timeZone: "UTC" });

  const [perPlatform, all, sp, camps, cur, before, mtd, budgets, fx] = await Promise.all([
    Promise.all(PLATFORMS.map(async (p) => ({ p, s: await daily(scope, range, { platform: p }) }))),
    daily(scope, range), splits(scope, range), campaignTable(scope, range), totals(scope, range), totals(scope, prev),
    splits(scope, { from: monthStart, to: today }),
    db.budget.findMany({ where: { month: new Date(`${monthStart}T00:00:00Z`), company: { clientId: c.client.id }, ...companyIdWhere(c.viewer) }, include: { company: { select: { name: true } } } }),
    fxTable(),
  ]);
  const dates = all.map((d) => d.date);
  const nDays = all.length || 1;
  const perDay = cur.spend / nDays, perDayPrev = before.spend / Math.max(1, Math.round((Date.parse(prev.to) - Date.parse(prev.from)) / 86_400_000) + 1);

  // Pacing rows: spent this month for the budget's company (and platform), the forecast at today's pace.
  const mtdTotal = mtd.byAccount.reduce((s, a) => s + a.m.spend, 0);
  const pacing = budgets.map((b) => {
    const budget = convert(Number(b.amount), b.currency, cur$, fx);
    const spent = mtd.byAccount.filter((a) => a.company === b.company.name && (!b.platform || a.platform === b.platform)).reduce((s, a) => s + a.m.spend, 0);
    const forecast = (spent / Math.max(1, dayOfMonth)) * dim;
    const r = budget ? forecast / budget : 0;
    return { id: b.id, company: b.company.name, platform: b.platform, budget, spent, forecast, status: r > 1.08 ? "over" : r < 0.85 ? "under" : "ok" };
  }).sort((a, b) => b.budget - a.budget);
  // The overall plan: budgets for all platforms where given, else the sum of per-platform ones (never both for one company).
  const plan = [...new Set(pacing.map((p) => p.company))].reduce((s, co) => {
    const rows = pacing.filter((p) => p.company === co);
    const overall = rows.filter((p) => !p.platform);
    return s + (overall.length ? overall : rows).reduce((x, p) => x + p.budget, 0);
  }, 0);
  const forecast = (mtdTotal / Math.max(1, dayOfMonth)) * dim;
  const left = Math.max(0, plan - mtdTotal);
  const daysLeftAtPace = mtdTotal > 0 ? left / (mtdTotal / dayOfMonth) : null;

  const lines: { tone: "good" | "bad" | "info"; text: string }[] = [];
  const okRows = pacing.filter((p) => p.status === "ok");
  if (okRows.length) lines.push({ tone: "good", text: `${okRows.slice(0, 3).map((p) => p.platform ? PLATFORM_META[p.platform].label : p.company).join(", ")} ${okRows.length === 1 ? "is" : "are"} pacing well.` });
  for (const p of pacing.filter((x) => x.status === "over").slice(0, 2)) {
    const runOut = p.spent > 0 ? Math.floor(p.budget / (p.spent / dayOfMonth)) : null;
    lines.push({ tone: "bad", text: `${p.platform ? PLATFORM_META[p.platform].label : p.company} is ${Math.round((p.forecast / p.budget - 1) * 100)}% over plan${runOut && runOut <= dim ? ` and will pass its budget on ${runOut} ${monthName.slice(0, 3)}` : ""}.` });
  }
  for (const p of pacing.filter((x) => x.status === "under").slice(0, 1)) lines.push({ tone: "info", text: `${p.company}${p.platform ? ` · ${PLATFORM_META[p.platform].label}` : ""} is only ${Math.round((p.spent / p.budget) * 100)}% used, so ${short(Math.max(0, p.budget - p.forecast))} ${cur$} may sit idle.` });
  if (!pacing.length) lines.push({ tone: "info", text: "No monthly budgets are set yet. Add them to see pacing and a month-end forecast." });

  // Running totals for the cards' lines.
  let run = 0;
  const cumulative = all.map((d) => (run += d.spend));
  const top = camps.slice(0, 5);
  const budgetsOf = new Map((await db.campaign.findMany({ where: { id: { in: top.map((x) => x.id) } }, select: { id: true, dailyBudget: true } })).map((x) => [x.id, x.dailyBudget]));
  const d = delta(cur.spend, before.spend), dd = delta(perDay, perDayPrev);
  const pct = (n: number | null) => (n == null ? undefined : `${n > 0 ? "+" : "−"}${Math.abs(Math.round(n))}%`);
  const accTotal = sp.byAccount.reduce((s, a) => s + a.m.spend, 0);

  return (
    <>
      <PageHeader title={t.spend} sub={`${rangeLabel(range)} · ${short(cur.spend)} ${cur$} · avg ${short(perDay)} ${cur$} a day`}>
        {canUse(c.viewer, "companies") && <Link href="/companies" className="inline-flex items-center rounded-[10px] border border-line bg-panel px-3.5 py-2 text-[13px] font-semibold hover:bg-mint">Set budgets</Link>}
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} />
      </PageHeader>
      <div className="space-y-4">
        <Story kick="This month, so far"
          title={plan > 0 ? <>You&apos;re on track to spend <em>{short(forecast)} of your {short(plan)}</em> budget.</> : <>You&apos;ve spent <em>{short(mtdTotal)} {cur$}</em> in {monthName} so far.</>}
          lines={lines}
          actions={canUse(c.viewer, "companies") ? <Link href="/companies" className="rounded-[10px] bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:opacity-90">{plan > 0 ? "Edit budgets" : "Set budgets"}</Link> : undefined} />

        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <StatCard label="Spent in this range" value={short(cur.spend)} unit={cur$} pill={pct(d)} spark={cumulative} />
          <StatCard label="Average a day" value={short(perDay)} unit={cur$} pill={pct(dd)} spark={all.map((x) => x.spend)} color="#0E9384" />
          <StatCard label="Month-end forecast" value={short(forecast)} unit={cur$} pill={plan ? `${Math.round((forecast / plan) * 100)}% of plan` : undefined} tone={plan && forecast > plan * 1.05 ? "bad" : "good"} spark={cumulative} color="#2ED3B7" />
          <StatCard label="Budget left this month" value={plan ? short(left) : "—"} unit={plan ? cur$ : undefined} pill={daysLeftAtPace != null && plan ? `${Math.max(0, Math.floor(daysLeftAtPace))} days at this pace` : undefined} tone={daysLeftAtPace != null && daysLeftAtPace < dim - dayOfMonth ? "warn" : "flat"} sub={!plan ? "No budgets set" : undefined} spark={plan ? cumulative.map((x) => plan - x) : undefined} color="#F3B547" />
        </div>

        <Panel title="Daily spend by platform" right={
          <span className="flex flex-wrap gap-3 text-xs">{perPlatform.filter((x) => x.s.length).map(({ p }) => <span key={p} className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px]" style={{ background: PLATFORM_META[p].color }} />{PLATFORM_META[p].label}</span>)}</span>
        }>
          <Chart height={280} option={stackedTrendOption(dates.map(dayLabel), perPlatform.filter((x) => x.s.length).sort((a, b) => b.s.reduce((s, y) => s + y.spend, 0) - a.s.reduce((s, y) => s + y.spend, 0)).map(({ p, s }) => {
            const m = new Map(s.map((x) => [x.date, x.spend]));
            return { name: PLATFORM_META[p].label, color: PLATFORM_META[p].color, data: dates.map((x) => m.get(x) ?? 0) };
          }))} />
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title={`${t.spend} · ${t.byCompany.toLowerCase()}`} right={cur$}>
            <BarList format={short} items={sp.byCompany.map((x, i) => ({ label: x.name, value: x.m.spend, color: ["#12B76A", "#0E9384", "#2ED3B7", "#3B9EEB", "#8ACB1F", "#F3B547"][i % 6] }))} />
          </Panel>
          <Panel title={`${t.spend} · ${t.byPlatform.toLowerCase()}`} right={cur$}>
            <BarList format={short} items={sp.byPlatform.map((x) => ({ label: PLATFORM_META[x.platform].label, value: x.m.spend, color: PLATFORM_META[x.platform].color }))} />
          </Panel>
        </div>

        {pacing.length > 0 && (
          <Panel title={`Budget pacing · ${monthName}`} right={canUse(c.viewer, "companies") ? <Link href="/companies" className="rounded-[10px] border border-line px-3 py-1.5 font-semibold text-ink hover:bg-mint">Edit budgets</Link> : undefined}>
            <p className="-mt-2 mb-2 text-[13px] text-muted">The bar shows what&apos;s spent. If it reaches the black line, spend matches the calendar.</p>
            <div className="overflow-x-auto">
              <table className="tbl min-w-[760px]">
                <thead><tr><th>Company</th><th>Platform</th><th className="num">Budget</th><th className="num">Spent</th><th>Pace · black line is today</th><th className="num">Forecast</th><th /></tr></thead>
                <tbody>
                  {pacing.map((p) => {
                    const used = p.budget ? p.spent / p.budget : 0, todayAt = dayOfMonth / dim;
                    return (
                      <tr key={p.id}>
                        <td className="font-semibold">{p.company}</td>
                        <td><span className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: p.platform ? PLATFORM_META[p.platform].color : "#F3B547" }} />{p.platform ? PLATFORM_META[p.platform].label : "All platforms"}</span></td>
                        <td className="num">{short(p.budget)}</td>
                        <td className="num font-semibold">{short(p.spent)}</td>
                        <td className="min-w-56">
                          <span className="relative block h-2 rounded-full bg-[#EEF1EC]">
                            <i className="absolute inset-y-0 start-0 block rounded-full" style={{ width: `${Math.min(100, used * 100)}%`, background: p.status === "over" ? "#F0705A" : p.status === "under" ? "#F3B547" : "#12B76A" }} />
                            <i className="absolute -top-1.5 block h-5 w-[2px] bg-ink" style={{ left: `${todayAt * 100}%` }} />
                          </span>
                        </td>
                        <td className="num">{short(p.forecast)}</td>
                        <td><Pill tone={p.status === "over" ? "bad" : p.status === "under" ? "warn" : "good"}>{p.status === "over" ? "Over plan" : p.status === "under" ? "Under plan" : "On track"}</Pill></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        )}

        <Panel title={t.byAccount}>
          <div className="overflow-x-auto">
            <table className="tbl min-w-[720px]">
              <thead><tr><th>{t.account}</th><th>{t.company}</th><th className="num">{t.spendLabel}</th><th>Share</th><th className="num">Per day</th><th>Billing currency</th></tr></thead>
              <tbody>
                {sp.byAccount.map((a) => (
                  <tr key={a.id}>
                    <td><span className="flex items-center gap-1.5 font-semibold"><i className="h-2 w-2 shrink-0 rounded-full" style={{ background: PLATFORM_META[a.platform].color }} />{a.name}</span><small className="text-xs text-muted">{PLATFORM_META[a.platform].label}</small></td>
                    <td>{a.company}</td>
                    <td className="num font-semibold">{short(a.m.spend)}</td>
                    <td><ShareBar share={accTotal ? a.m.spend / accTotal : 0} color={PLATFORM_META[a.platform].color} /></td>
                    <td className="num">{Math.round(a.m.spend / nDays).toLocaleString("en-US")}</td>
                    <td>{a.currency}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title={t.campaigns} right={<Link href="/campaigns" className="hover:text-ink">Top {top.length} of {camps.length} →</Link>}>
          <table className="tbl">
            <thead><tr><th>{t.campaign}</th><th>{t.status}</th><th className="num">{t.spendLabel}</th><th className="num">Share</th><th className="num">Daily budget</th></tr></thead>
            <tbody>
              {top.map((x) => (
                <tr key={x.id}>
                  <td><Link href={`/campaigns/${x.id}`} className="flex items-center gap-1.5 font-semibold hover:underline"><i className="h-2 w-2 shrink-0 rounded-full" style={{ background: PLATFORM_META[x.platform].color }} />{x.name}</Link><small className="text-xs text-muted">{PLATFORM_META[x.platform].label}</small></td>
                  <td><Pill tone={x.status === "ACTIVE" ? "good" : "flat"}>{x.status === "ACTIVE" ? "Active" : x.status.charAt(0) + x.status.slice(1).toLowerCase()}</Pill></td>
                  <td className="num font-semibold">{short(x.m.spend)}</td>
                  <td className="num">{cur.spend ? ((x.m.spend / cur.spend) * 100).toFixed(1) : 0}%</td>
                  <td className="num">{budgetsOf.get(x.id) ? `${Number(budgetsOf.get(x.id)).toLocaleString("en-US")} ${x.account.currency}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </>
  );
}
