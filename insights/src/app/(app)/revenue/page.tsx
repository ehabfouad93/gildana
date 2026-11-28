import Link from "next/link";
import { rebuildAttributionAction } from "@/app/actions/revenue";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { money0 } from "@/lib/approvals";
import { pageContext, qs, type SP } from "@/lib/page";
import { canEdit } from "@/lib/tenancy";
import { MODELS, MODEL_LABEL, type Model } from "@/modules/revenue/attribution";
import { WINDOW_DAYS } from "@/modules/revenue/build";
import { DIMS, DIM_NAME, modelComparison, ratios, revenueReport, type Dim, type RevRow } from "@/modules/revenue/report";

export const metadata = { title: "Revenue" };

const n0 = (n: number) => (Math.round(n * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
const pct = (n: number | null) => (n == null ? "—" : n < 0.1 ? `${(n * 100).toFixed(1)}%` : `${Math.round(n * 100)}%`);

/** Ad spend joined to qualified leads, meetings, reservations, sales and revenue from the CRM — with the attribution model in view. */
export default async function Revenue({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "revenue");
  const model = ((MODELS as readonly string[]).includes(c.one("model")) ? c.one("model") : "last") as Model;
  const by = ((DIMS as readonly string[]).includes(c.one("by")) ? c.one("by") : "platform") as Dim;
  const all = await db.adAccount.count({ where: { connection: { clientId: c.client.id }, enabled: true } });
  const whole = !c.viewer.access && !c.companyId && !c.platform && !c.acc.length && !c.entityPick && c.scope.accountIds.length >= all;
  const s = { clientId: c.client.id, accountIds: c.scope.accountIds, currency: c.scope.currency, reportingCurrency: c.client.reportingCurrency, whole };
  const [rep, cmp, lastBuilt, running] = await Promise.all([
    revenueReport(s, c.range, model, by), modelComparison(s, c.range),
    db.attributionRecord.findFirst({ where: { clientId: c.client.id }, select: { id: true } }),
    db.experiment.count({ where: { clientId: c.client.id, status: "running" } }),
  ]);
  const money = (v: number | null) => (v == null ? "—" : money0(v, c.scope.currency));
  const t = rep.total, r = ratios(t);
  const kpis: [string, string, string?][] = [
    ["Spend", money(t.spend)], ["Leads (platforms)", n0(t.leads), `CPL ${money(r.cpl)}`], ["Qualified", n0(t.qualified), `CPQL ${money(r.cpql)} · ${pct(r.qualifiedRate)} of leads`],
    ["Meetings", n0(t.meetings), `${money(r.costPerMeeting)} each · ${pct(r.attendance)} attended`], ["Reservations", n0(t.reservations), `${money(r.costPerReservation)} each`],
    ["Sales", n0(t.purchases), `CAC ${money(r.cac)}`], ["Revenue", money(t.revenue), `ROAS ${r.roas == null ? "—" : `${r.roas.toFixed(1)}×`}`],
  ];
  const funnel: [string, number][] = [["Leads", t.leads], ["Qualified", t.qualified], ["Meetings", t.meetings], ["Attended", t.attended], ["Reservations", t.reservations], ["Sales", t.purchases]];
  const top = Math.max(1, ...funnel.map((f) => f[1]));
  const link = (patch: Record<string, string>) => `/revenue${qs(c.sp, patch)}`;

  return (
    <>
      <PageHeader title="Revenue" sub={`${c.range.from} → ${c.range.to} · outcomes from your CRM, credited to ads with the ${MODEL_LABEL[model].toLowerCase()} model (${WINDOW_DAYS}-day window)`}>
        <Filters t={c.t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={c.range} days={c.one("days")} extra={{ model, by }} />
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Model:</span>
        {MODELS.map((m) => <Link key={m} href={link({ model: m })} className={`pill border ${m === model ? "border-accent text-accent" : "border-line"}`}>{MODEL_LABEL[m]}</Link>)}
        <span className="ms-auto flex gap-2">
          <Link className="btn-ghost" href="/revenue/models">Prediction models</Link>
          <Link className="btn-ghost" href="/revenue/experiments">Incrementality experiments{running ? ` (${running} running)` : ""}</Link>
          {canEdit(c.viewer) && <form action={rebuildAttributionAction}><button className="btn-ghost">Recalculate</button></form>}
        </span>
      </div>

      {!lastBuilt && <div className="card mb-4 text-sm">No attributed outcomes yet. They come from CRM stages, meetings, reservations and sales (Customers → CRM &amp; conversions) and are recalculated nightly — or press Recalculate.</div>}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {kpis.map(([label, value, sub]) => <div key={label} className="card !p-3"><div className="text-xs text-muted">{label}</div><div className="text-xl font-semibold tabular-nums">{value}</div>{sub && <div className="text-xs text-muted">{sub}</div>}</div>)}
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <div className="card text-sm lg:col-span-2">
          <h2 className="mb-3 font-semibold">Funnel</h2>
          <div className="space-y-1.5">
            {funnel.map(([label, v], i) => (
              <div key={label} className="flex items-center gap-3">
                <span className="w-24 text-xs text-muted">{label}</span>
                <span className="h-5 rounded bg-accent/80" style={{ width: `${Math.max(1, (v / top) * 100)}%` }} />
                <span className="text-xs tabular-nums">{n0(v)}{i > 0 && funnel[i - 1][1] ? <span className="text-muted"> · {pct(v / funnel[i - 1][1])} of {funnel[i - 1][0].toLowerCase()}</span> : null}</span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">Leads are what the platforms report; the steps after come from your CRM, counted when they happened. Attributed — credit for outcomes, not proof the ads caused them. For measured incremental results run a holdout experiment.</p>
        </div>
        <div className="card overflow-x-auto text-sm">
          <h2 className="mb-1 font-semibold">Sales credited by each model</h2>
          <p className="mb-2 text-xs text-muted">Same sales, different rules for who gets the credit.</p>
          <table className="tbl text-xs">
            <thead><tr><th /><th className="num">Last</th><th className="num">First</th><th className="num">Linear</th><th className="num">Position</th></tr></thead>
            <tbody>{cmp.map((x) => <tr key={x.label}><td>{x.label}</td>{MODELS.map((m) => <td key={m} className="num">{n0(x.credit[m] ?? 0)}</td>)}</tr>)}{!cmp.length && <tr><td colSpan={5} className="text-muted">No sales in this period.</td></tr>}</tbody>
          </table>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <div className="mb-2 flex flex-wrap gap-1 text-sm">
          {DIMS.map((d) => <Link key={d} href={link({ by: d })} className={`pill border ${d === by ? "border-accent text-accent" : "border-line"}`}>{DIM_NAME[d]}</Link>)}
        </div>
        <table className="tbl">
          <thead><tr><th>{DIM_NAME[by]}</th><th className="num">Spend</th><th className="num">Leads</th><th className="num">CPL</th><th className="num">Qualified</th><th className="num">CPQL</th><th className="num">Meetings</th><th className="num">Cost / meeting</th><th className="num">Attended</th><th className="num">Reservations</th><th className="num">Cost / reservation</th><th className="num">Sales</th><th className="num">CAC</th><th className="num">Revenue</th><th className="num">ROAS</th></tr></thead>
          <tbody>
            {[...rep.rows, t].map((row: RevRow) => {
              const x = ratios(row);
              const isTotal = row.key === "total";
              return (
                <tr key={row.key} className={isTotal ? "font-semibold" : ""}>
                  <td className="!whitespace-normal">{by === "campaign" && !isTotal && !row.key.startsWith("~") ? <Link className="hover:underline" href={`/campaigns/${row.key}`}>{row.label}</Link> : row.label}</td>
                  <td className="num">{money(row.spend)}</td><td className="num">{row.spend == null && !row.leads ? "—" : n0(row.leads)}</td><td className="num">{money(x.cpl)}</td>
                  <td className="num">{n0(row.qualified)}</td><td className="num">{money(x.cpql)}</td><td className="num">{n0(row.meetings)}</td><td className="num">{money(x.costPerMeeting)}</td>
                  <td className="num">{n0(row.attended)}</td><td className="num">{n0(row.reservations)}</td><td className="num">{money(x.costPerReservation)}</td>
                  <td className="num">{n0(row.purchases)}</td><td className="num">{money(x.cac)}</td><td className="num">{money(row.revenue)}</td><td className="num">{x.roas == null ? "—" : `${x.roas.toFixed(1)}×`}</td>
                </tr>
              );
            })}
            {!rep.rows.length && <tr><td colSpan={15} className="text-muted">Nothing in this period.</td></tr>}
          </tbody>
        </table>
        {!whole && <p className="mt-2 text-xs text-muted">Filtered to some accounts or campaigns: only outcomes credited to their campaigns are shown (organic and unattributed outcomes are in the unfiltered view).</p>}
      </div>
    </>
  );
}
