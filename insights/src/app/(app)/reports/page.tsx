import { createShareAction, revokeShareAction } from "@/app/actions/share";
import { Chart } from "@/components/chart";
import { stackedTrendOption } from "@/components/charts";
import { StatCard, dayLabel, short } from "@/components/bits";
import { CopyButton } from "@/components/copy";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { lastNDays } from "@/lib/dates";
import { delta } from "@/lib/metrics";
import { pageContext, type SP } from "@/lib/page";
import { PLATFORMS, PLATFORM_META } from "@/lib/platforms";
import { daily, totals } from "@/lib/queries";
import { shareRange } from "@/lib/share";
import { canEdit, scopedAccountIds, shareWhere } from "@/lib/tenancy";

export const metadata = { title: "Reports" };

const pill = (d: number | null) => (d == null ? undefined : Math.round(Math.abs(d)) === 0 ? "0%" : `${d >= 0 ? "+" : "−"}${Math.abs(Math.round(d))}%`);
const tone = (d: number | null, goodWhenUp = true) => (d == null ? "flat" : (d >= 0) === goodWhenUp ? "good" : "bad");

/** Live, read-only report links — with a preview of what the client will see. */
export default async function Reports({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "reports");
  const v = c.viewer, sp = c.sp;
  const edit = canEdit(v);
  const accountIds = await scopedAccountIds(v.clientId, { access: v.access });
  const [companies, campaigns, links, cur, prev, perPlatform] = await Promise.all([
    // Limited users can share only companies they were given whole (or single campaigns).
    db.company.findMany({ where: { clientId: v.clientId, ...(v.access ? { id: { in: v.access.companyIds } } : {}) }, orderBy: { name: "asc" } }),
    db.campaign.findMany({ where: { accountId: { in: accountIds } }, orderBy: { name: "asc" }, select: { id: true, name: true, platform: true } }),
    db.shareLink.findMany({ where: await shareWhere(v), orderBy: { createdAt: "desc" } }),
    totals(c.scope, c.range), totals(c.scope, c.prev),
    Promise.all(PLATFORMS.map(async (p) => ({ p, s: await daily(c.scope, c.range, { platform: p }) }))),
  ]);
  const base = process.env.APP_URL ?? "";
  const def = lastNDays(30);
  const pre = { campaign: typeof sp.campaign === "string" ? sp.campaign : "" };
  const cur$ = c.scope.currency;
  const dates = [...new Set(perPlatform.flatMap((x) => x.s.map((d) => d.date)))].sort();
  const series = (k: "spend" | "leads" | "cpl" | "conversions") => dates.map((d) => {
    const rows = perPlatform.flatMap((x) => x.s.filter((y) => y.date === d));
    const spend = rows.reduce((s, y) => s + y.spend, 0), leads = rows.reduce((s, y) => s + y.leads, 0);
    return k === "spend" ? spend : k === "leads" ? leads : k === "cpl" ? (leads ? spend / leads : null) : rows.reduce((s, y) => s + y.conversions, 0);
  });
  const stacks = perPlatform.filter((x) => x.s.length).sort((a, b) => b.s.reduce((s, y) => s + y.spend, 0) - a.s.reduce((s, y) => s + y.spend, 0)).map(({ p, s }) => {
    const m = new Map(s.map((y) => [y.date, y.spend]));
    return { name: PLATFORM_META[p].label, color: PLATFORM_META[p].color, data: dates.map((d) => m.get(d) ?? 0) };
  });

  return (
    <>
      <PageHeader title="Reports" sub="A live, read-only link for your client. Always the latest numbers, ready to print as PDF." share={false} />
      <div className="mb-4 grid items-start gap-4 lg:grid-cols-[1fr_1.75fr]">
        <form action={createShareAction} className="card space-y-3" method="post">
          <h2 className="font-semibold">Build a report</h2>
          <div><label className="label">Title</label><input className="input" name="title" defaultValue={`${new Date().toLocaleDateString("en-GB", { month: "long" })} performance · ${c.client.name}`} /></div>
          <div><label className="label">Company</label>
            <select className="input" name="companyId">{(!v.access || !companies.length) && <option value="">{v.access ? "— pick a campaign below —" : "All companies"}</option>}{companies.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div><label className="label">Platform</label>
            <select className="input" name="platform"><option value="">All platforms</option>{PLATFORMS.map((p) => <option key={p} value={PLATFORM_META[p].slug}>{PLATFORM_META[p].label}</option>)}</select></div>
          <div><label className="label">Single campaign (optional)</label>
            <select className="input" name="campaignId" defaultValue={pre.campaign}><option value="">—</option>{campaigns.map((x) => <option key={x.id} value={x.id}>{PLATFORM_META[x.platform].label} · {x.name}</option>)}</select></div>
          <fieldset>
            <legend className="label">Dates</legend>
            <div className="grid gap-1 rounded-lg bg-bg p-[3px] text-sm">
              <label className="flex flex-wrap items-center gap-2 rounded-md px-2.5 py-1.5 text-muted has-[:checked]:bg-panel has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-[0_1px_2px_rgba(0,0,0,.06)]">
                <input type="radio" name="rangeMode" value="rolling" defaultChecked className="accent-[#12B76A]" /> Rolling: last <input className="input !w-16 !py-0.5" name="days" type="number" defaultValue={30} min={1} /> days
              </label>
              <label className="flex flex-wrap items-center gap-2 rounded-md px-2.5 py-1.5 text-muted has-[:checked]:bg-panel has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-[0_1px_2px_rgba(0,0,0,.06)]">
                <input type="radio" name="rangeMode" value="fixed" className="accent-[#12B76A]" /> Fixed:
                <input className="input !w-auto !py-0.5" type="date" name="from" defaultValue={def.from} />→<input className="input !w-auto !py-0.5" type="date" name="to" defaultValue={def.to} />
              </label>
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label">Password (optional)</label><input className="input" name="password" type="text" autoComplete="off" /></div>
            <div><label className="label">Expires after (days)</label><input className="input" name="expiresDays" type="number" defaultValue={0} min={0} placeholder="0 = never" /></div>
          </div>
          {edit ? <button className="btn">Create live link</button> : <p className="text-sm text-muted">Read-only users can view reports but not create links.</p>}
          <p className="text-xs text-muted">0 days = never expires. Every link opens a print-ready page; use “Download PDF” there to save it as a file.</p>
        </form>

        <section className="card">
          <h2 className="mb-3 font-semibold">What your client sees</h2>
          <div className="rounded-[14px] border border-line bg-bg/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><b>{c.client.name}</b><span className="pill bg-bg text-muted">{c.range.from} → {c.range.to}</span></div>
              <span className="text-xs text-muted">Prepared by Gildana · Download PDF</span>
            </div>
            <h3 className="serif my-3 text-[28px] leading-[1.1] text-forest [&_em]:text-accent">{short(cur.leads)} leads, <em>{short(cur.conversions)} results</em>, {short(cur.spend)} {cur$} spent.</h3>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              <StatCard label="Spend" value={short(cur.spend)} unit={cur$} pill={pill(delta(cur.spend, prev.spend))} tone="flat" spark={series("spend")} />
              <StatCard label="Leads" value={short(cur.leads)} pill={pill(delta(cur.leads, prev.leads))} tone={tone(delta(cur.leads, prev.leads))} spark={series("leads")} color="#0E9384" />
              <StatCard label="Cost per lead" value={cur.cpl == null ? "—" : short(cur.cpl)} unit={cur.cpl == null ? undefined : cur$} pill={pill(delta(cur.cpl, prev.cpl))} tone={tone(delta(cur.cpl, prev.cpl), false)} spark={series("cpl")} color="#2ED3B7" />
              <StatCard label="Results" value={short(cur.conversions)} pill={pill(delta(cur.conversions, prev.conversions))} tone={tone(delta(cur.conversions, prev.conversions))} spark={series("conversions")} color="#3B9EEB" />
            </div>
            {dates.length > 1 && <div className="mt-3"><Chart height={200} option={stackedTrendOption(dates.map(dayLabel), stacks)} /></div>}
            <p className="mt-2 text-[13px] text-muted">Read-only. No account needed. Numbers update after every sync.</p>
          </div>
        </section>
      </div>

      <section className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Live links</h2>
        <table className="tbl">
          <thead><tr><th>Report</th><th>Access</th><th>Expires</th><th className="num">Opened</th><th /></tr></thead>
          <tbody>
            {links.map((l) => {
              const url = `${base}/s/${l.token}`;
              const r = shareRange(l);
              const expired = l.expiresAt && l.expiresAt < new Date();
              const scope = l.campaignId ? `Single campaign · ${campaigns.find((x) => x.id === l.campaignId)?.name ?? ""}` : [l.companyId ? companies.find((x) => x.id === l.companyId)?.name : "Whole account", l.platform ? PLATFORM_META[l.platform].label : "all platforms"].join(" · ");
              const days = l.expiresAt ? Math.ceil((l.expiresAt.getTime() - Date.now()) / 864e5) : null;
              return (
                <tr key={l.id} className={expired ? "opacity-50" : ""}>
                  <td className="!whitespace-normal">
                    <div className="flex items-center gap-3">
                      <span aria-hidden="true" className="grid h-12 w-10 shrink-0 content-start gap-1 rounded-md border border-line bg-panel p-1.5 shadow-sm"><i className="h-1 rounded bg-line" /><span className="grid grid-cols-2 gap-1"><i className="h-2 rounded bg-[#E3F7EC]" /><i className="h-2 rounded bg-[#E3F7EC]" /></span><i className="h-1 rounded bg-line" /></span>
                      <span><b className="block">{l.title}</b><span className="text-[13px] text-muted">{scope} · {l.rangeDays ? `Rolling: last ${l.rangeDays} days` : `${r.from} → ${r.to}`}</span></span>
                    </div>
                  </td>
                  <td>{l.passwordHash ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">🔒 password</span> : <span className="pill bg-[#E4F1FC] text-[#1F6FB0]">Open link</span>}</td>
                  <td className="text-[13px]">{expired ? "Expired" : days == null ? "Never" : `${days} day${days === 1 ? "" : "s"}`}</td>
                  <td className="num">{l.views} open{l.views === 1 ? "" : "s"}</td>
                  <td>
                    <div className="flex items-center justify-end gap-3">
                      <CopyButton text={url} />
                      <a className="text-sm font-semibold text-accent hover:underline" href={`/s/${l.token}`} target="_blank">Open</a>
                      {edit && <form action={revokeShareAction}><input type="hidden" name="id" value={l.id} /><button className="text-sm text-bad hover:underline">Revoke</button></form>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!links.length && <tr><td colSpan={5} className="py-6 text-center text-muted">No links yet. Build one on the left and send it to your client.</td></tr>}
          </tbody>
        </table>
      </section>
    </>
  );
}
