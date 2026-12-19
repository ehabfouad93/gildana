import Link from "next/link";
import { rebuildAttributionAction } from "@/app/actions/revenue";
import { StatCard, short } from "@/components/bits";
import { Filters } from "@/components/filters";
import { RevenueNav } from "@/components/revenue-nav";
import { PageHeader } from "@/components/shell";
import { Story } from "@/components/story";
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
const sh = (n: number | null) => (n == null ? "—" : short(n));
const COLOR: Record<string, string> = { Meta: "#12B76A", Google: "#0E9384", "Google Ads": "#0E9384", TikTok: "#2ED3B7", LinkedIn: "#3B9EEB", Snapchat: "#8ACB1F", DV360: "#F3B547", StackAdapt: "#6E8B7D" };
const FUNNEL_COL = ["#12B76A", "#0E9384", "#2ED3B7", "#3B9EEB", "#F3B547", "#12B76A"];
const MODEL_HELP: Record<Model, [string, string]> = {
  last: ["L", "Who closed it. Good for daily buying decisions."],
  first: ["F", "Who found the buyer. Good for awareness budgets."],
  linear: ["≈", "Shares the credit equally. Good for the monthly review."],
  position: ["P", "Most credit to the first and last touch. A middle ground."],
};

type Change = { pill?: string; up?: boolean };
function change(cur: number | null, prev: number | null, abs = false): Change {
  if (cur == null || prev == null || (!cur && !prev)) return {};
  if (abs) { const d = cur - prev; return { pill: `${d >= 0 ? "+" : "−"}${n0(Math.abs(d))}`, up: d >= 0 }; }
  if (!prev) return {};
  const d = (cur - prev) / Math.abs(prev);
  if (Math.round(Math.abs(d) * 100) === 0) return { pill: "0%" };
  return { pill: `${d >= 0 ? "+" : "−"}${Math.abs(Math.round(d * 100))}%`, up: d >= 0 };
}
const tone = (c: Change, goodWhenUp = true) => (!c.pill ? "flat" : c.up === goodWhenUp ? "good" : "bad");
const Dot = ({ label }: { label: string }) => <i className="h-[9px] w-[9px] shrink-0 rounded-[3px]" style={{ background: COLOR[label] ?? "#B8C4BD" }} />;

/** Ad spend joined to qualified leads, meetings, reservations, sales and revenue from the CRM — with the attribution model in view. */
export default async function Revenue({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "revenue");
  const model = ((MODELS as readonly string[]).includes(c.one("model")) ? c.one("model") : "last") as Model;
  const by = ((DIMS as readonly string[]).includes(c.one("by")) ? c.one("by") : "platform") as Dim;
  const all = await db.adAccount.count({ where: { connection: { clientId: c.client.id }, enabled: true } });
  const whole = !c.viewer.access && !c.companyId && !c.platform && !c.acc.length && !c.entityPick && c.scope.accountIds.length >= all;
  const s = { clientId: c.client.id, accountIds: c.scope.accountIds, currency: c.scope.currency, reportingCurrency: c.client.reportingCurrency, whole };
  const [rep, before, cmp, byPlatform, lastBuilt, running] = await Promise.all([
    revenueReport(s, c.range, model, by), revenueReport(s, c.prev, model, "platform"), modelComparison(s, c.range),
    by === "platform" ? null : revenueReport(s, c.range, model, "platform"),
    db.attributionRecord.findFirst({ where: { clientId: c.client.id }, select: { id: true } }),
    db.experiment.count({ where: { clientId: c.client.id, status: "running" } }),
  ]);
  const cur$ = c.scope.currency;
  const money = (v: number | null) => (v == null ? "—" : money0(v, cur$));
  const t = rep.total, r = ratios(t), p = before.total, pr = ratios(p);
  const plat = (byPlatform ?? rep).rows;
  const link = (patch: Record<string, string>) => `/revenue${qs(c.sp, patch)}`;

  // The story: where the money came from, in plain words.
  const lines: { tone: "good" | "bad" | "info"; text: React.ReactNode }[] = [];
  let title: React.ReactNode;
  const topRev = plat.filter((x) => x.revenue > 0).sort((a, b) => b.revenue - a.revenue)[0];
  if (t.revenue > 0 && topRev) {
    title = <>{short(t.revenue)} {cur$} in sales this period, and <em>{topRev.label} closed {pct(topRev.revenue / t.revenue)}</em> of them.</>;
    lines.push({ tone: "good", text: `${n0(t.purchases)} sale${t.purchases === 1 ? "" : "s"} from ${short(t.spend ?? 0)} ${cur$} of ads: about ${sh(r.cac)} ${cur$} to win one buyer.` });
    const swing = cmp.map((x) => ({ label: x.label, d: (x.credit.first ?? 0) - (x.credit.last ?? 0) })).sort((a, b) => b.d - a.d)[0];
    if (swing && swing.d >= 1) lines.push({ tone: "info", text: `${swing.label} finds more buyers than it closes: ${n0(swing.d)} more sales on first touch than on last touch.` });
  } else {
    title = t.leads ? <>{n0(t.leads)} leads this period. <em>No sales credited</em> to ads yet.</> : <>No leads or sales <em>credited</em> in this period yet.</>;
    if (t.leads) lines.push({ tone: "info", text: `${short(t.spend ?? 0)} ${cur$} of ads brought ${n0(t.leads)} leads at ${money(r.cpl)} each.` });
  }
  const weak = plat.filter((x) => x.leads >= 50).map((x) => ({ x, q: x.qualified / x.leads })).sort((a, b) => a.q - b.q)[0];
  const avgQ = t.leads ? t.qualified / t.leads : 0;
  if (weak && t.qualified > 0 && weak.q < avgQ * 0.75) lines.push({ tone: "bad", text: `${weak.x.label} leads qualify less (${pct(weak.q)} against ${pct(avgQ)} overall). Worth checking the form questions.` });
  else if (!t.revenue) {
    const cheap = plat.filter((x) => x.leads >= 20 && x.spend).sort((a, b) => a.spend! / a.leads - b.spend! / b.leads)[0];
    if (cheap && plat.length > 1) lines.push({ tone: "good", text: `${cheap.label} brings the cheapest leads, at ${money(cheap.spend! / cheap.leads)} each.` });
    lines.push({ tone: "bad", text: lastBuilt ? "Sales show here once your CRM marks people as reserved or bought." : "Nothing from your CRM yet: connect stages and sales (Customers → CRM & conversions), then press Recalculate." });
  }

  const rev = change(t.revenue, p.revenue), sales = change(t.purchases, p.purchases, true), cac = change(r.cac, pr.cac);
  const roas: Change = r.roas != null && pr.roas != null && (r.roas || pr.roas) ? { pill: `${r.roas >= pr.roas ? "+" : "−"}${Math.abs(r.roas - pr.roas).toFixed(1)}`, up: r.roas >= pr.roas } : {};
  const funnel: [string, number][] = [["Leads", t.leads], ["Qualified", t.qualified], ["Meetings", t.meetings], ["Attended", t.attended], ["Reservations", t.reservations], ["Sales", t.purchases]];
  const top = Math.max(1, ...funnel.map((f) => f[1]));

  return (
    <>
      <PageHeader title="Revenue" sub="From ad click to signed contract: what the CRM says happened after the lead">
        <Link className="btn-ghost" href="/revenue/models">Prediction models</Link>
        {canEdit(c.viewer) && <form action={rebuildAttributionAction}><button className="btn">Recalculate</button></form>}
        <Filters t={c.t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={c.range} days={c.one("days")} extra={{ model, by }} />
      </PageHeader>

      <RevenueNav active="/revenue" right={
        <div className="seg" aria-label="Credit model">
          {MODELS.map((m) => <Link key={m} href={link({ model: m })} className={m === model ? "on" : ""}>{MODEL_LABEL[m].replace(/ \(.*\)$/, "")}</Link>)}
        </div>
      } />

      <div className="mb-4">
        <Story kick="Where the money came from" title={title} lines={lines}
          note={{ text: "Credit, not proof. A holdout test tells you what the ads really caused.", by: "your Gildana analyst" }}
          actions={<>
            <Link className="btn-ghost" href="/customers?stage=purchase">See the sales</Link>
            <Link className="btn-ghost" href="/revenue/experiments">{running ? `${running} holdout test${running === 1 ? "" : "s"} running` : "Start a holdout test"}</Link>
          </>} />
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Revenue" value={short(t.revenue)} unit={cur$} pill={rev.pill} tone={tone(rev)} sub={`from ${short(t.spend ?? 0)} ${cur$} of ads`} />
        <StatCard label="Sales" value={n0(t.purchases)} pill={sales.pill} tone={tone(sales)} sub={`${n0(t.reservations)} reservations · ${n0(t.meetings)} meetings`} />
        <StatCard label="Cost to win a buyer" value={sh(r.cac)} unit={r.cac == null ? undefined : cur$} pill={cac.pill} tone={tone(cac, false)} sub={r.cpql == null ? `${money(r.cpl)} a lead` : `${money(r.cpl)} a lead · ${money(r.cpql)} a qualified lead`} />
        <StatCard label="Return on ad spend" value={r.roas == null ? "—" : r.roas.toFixed(1)} unit={r.roas == null ? undefined : "×"} pill={roas.pill} tone={tone(roas)} sub={`${MODEL_LABEL[model]} · ${WINDOW_DAYS}-day window`} />
      </div>

      <section className="card mb-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Funnel</h2>
          <span className="flex gap-3 text-xs text-muted">
            <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#12B76A]" />Platforms</span>
            <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#F3B547]" />Your CRM</span>
          </span>
        </div>
        <div className="grid grid-cols-3 gap-x-3 gap-y-5 md:grid-cols-6">
          {funnel.map(([label, v], i) => {
            const step = i > 0 && funnel[i - 1][1] ? v / funnel[i - 1][1] : null;
            return (
              <div key={label} className="flex min-w-0 flex-col">
                <div className="text-[13px] text-muted">{label}</div>
                <div className="text-[26px] font-bold leading-tight tracking-[-0.02em] tabular-nums">{n0(v)}</div>
                <div className="h-4 text-xs font-semibold text-accent">{step != null ? `→ ${pct(step)}` : ""}</div>
                <div className="mt-2 flex h-40 items-end border-b border-line">
                  <div className="mx-auto w-[78%] rounded-t-md" style={{ height: `${Math.max(v ? 3 : 1.5, (v / top) * 100)}%`, background: FUNNEL_COL[i], opacity: v ? 1 : 0.35 }} title={`${label}: ${n0(v)}`} />
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-muted">Leads are what the platforms report; the steps after come from your CRM, counted when they happened. Attributed means credit for outcomes, not proof the ads caused them.</p>
      </section>

      <div className="mb-4 grid gap-4 lg:grid-cols-[1.7fr_1fr]">
        <section className="card overflow-x-auto">
          <h2 className="font-semibold">Sales credited by each model</h2>
          <p className="mb-2 text-xs text-muted">Same sales, different rules for who gets the credit.</p>
          <table className="tbl">
            <thead><tr><th>Platform</th>{MODELS.map((m) => <th key={m} className="num">{MODEL_LABEL[m].split(" ")[0].replace(/-based$/, "")}</th>)}</tr></thead>
            <tbody>
              {cmp.map((x) => (
                <tr key={x.label}>
                  <td><span className="flex items-center gap-2 font-medium"><Dot label={x.label} />{x.label}</span></td>
                  {MODELS.map((m) => <td key={m} className={`num ${m === model ? "font-semibold" : ""}`}>{n0(x.credit[m] ?? 0)}</td>)}
                </tr>
              ))}
              {!cmp.length && <tr><td colSpan={MODELS.length + 1} className="py-6 text-center text-muted">No sales in this period.</td></tr>}
            </tbody>
          </table>
        </section>
        <section className="card">
          <h2 className="mb-2 font-semibold">Which model should I read?</h2>
          <div className="grid gap-2">
            {MODELS.map((m) => (
              <Link key={m} href={link({ model: m })} aria-current={m === model ? "true" : undefined} className={`flex items-start gap-3 rounded-xl border p-3 transition-colors ${m === model ? "border-accent bg-accent/5" : "border-line hover:bg-bg"}`}>
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#E3F7EC] text-sm font-bold text-[#0E8A50]">{MODEL_HELP[m][0]}</span>
                <span><span className="block font-semibold">{MODEL_LABEL[m]}</span><span className="text-[13px] text-muted">{MODEL_HELP[m][1]}</span></span>
              </Link>
            ))}
          </div>
        </section>
      </div>

      <section className="card overflow-x-auto">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Cost of each step, by {DIM_NAME[by].toLowerCase()}</h2>
            <p className="text-xs text-muted">All money in {cur$} · {MODEL_LABEL[model].toLowerCase()}</p>
          </div>
          <div className="seg flex-wrap">{DIMS.map((d) => <Link key={d} href={link({ by: d })} className={d === by ? "on" : ""}>{DIM_NAME[d]}</Link>)}</div>
        </div>
        <table className="tbl">
          <thead><tr><th>{DIM_NAME[by]}</th><th className="num">Spend</th><th className="num">Leads</th><th className="num">CPL</th><th className="num">Qualified</th><th className="num">CPQL</th><th className="num">Meetings</th><th className="num">Cost / meeting</th><th className="num">Attended</th><th className="num">Reserv.</th><th className="num">Cost / reserv.</th><th className="num">Sales</th><th className="num">CAC</th><th className="num">Revenue</th><th className="num">ROAS</th></tr></thead>
          <tbody>
            {[...rep.rows, t].map((row: RevRow) => {
              const x = ratios(row);
              const isTotal = row.key === "total";
              const name = by === "campaign" && !isTotal && !row.key.startsWith("~") ? <Link className="hover:underline" href={`/campaigns/${row.key}`}>{row.label}</Link> : row.label;
              return (
                <tr key={row.key} className={isTotal ? "font-semibold" : ""}>
                  <td className="!whitespace-normal">{by === "platform" && !isTotal ? <span className="flex items-center gap-2 font-medium"><Dot label={row.label} />{name}</span> : name}</td>
                  <td className="num">{sh(row.spend)}</td><td className="num">{row.spend == null && !row.leads ? "—" : n0(row.leads)}</td><td className="num">{sh(x.cpl)}</td>
                  <td className="num">{n0(row.qualified)}</td><td className="num">{sh(x.cpql)}</td><td className="num">{n0(row.meetings)}</td><td className="num">{sh(x.costPerMeeting)}</td>
                  <td className="num">{n0(row.attended)}</td><td className="num">{n0(row.reservations)}</td><td className="num">{sh(x.costPerReservation)}</td>
                  <td className="num">{n0(row.purchases)}</td><td className="num">{sh(x.cac)}</td><td className="num font-semibold">{short(row.revenue)}</td><td className="num font-semibold">{x.roas == null ? "—" : `${x.roas.toFixed(1)}×`}</td>
                </tr>
              );
            })}
            {!rep.rows.length && <tr><td colSpan={15} className="text-muted">Nothing in this period.</td></tr>}
          </tbody>
        </table>
        {!whole && <p className="mt-2 text-xs text-muted">Filtered to some accounts or campaigns: only outcomes credited to their campaigns are shown (organic and unattributed outcomes are in the unfiltered view).</p>}
      </section>
    </>
  );
}
