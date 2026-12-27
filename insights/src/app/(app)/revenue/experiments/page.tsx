import Link from "next/link";
import { createExperimentAction, stopExperimentAction } from "@/app/actions/revenue";
import { ConfirmButton } from "@/components/confirm-button";
import { RevenueNav } from "@/components/revenue-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { EVENT_LABEL } from "@/modules/customers/profile";
import { experimentResult, METRICS } from "@/modules/revenue/experiments";

export const metadata = { title: "Experiments" };

const pct = (n: number, d = 1) => `${(n * 100).toFixed(d)}%`;

/**
 * Incrementality: what advertising to an audience actually adds, measured by
 * keeping a random holdout share out of the ad platforms.
 */
export default async function Experiments() {
  const v = await requireModule("revenue");
  const edit = canEdit(v) && canFeature(v, "revenue.experiments");
  const scope = { clientId: v.clientId, ...(v.access ? { audience: { companyId: { in: v.companyIds } } } : {}) };
  const [exps, audiences] = await Promise.all([
    db.experiment.findMany({ where: scope, orderBy: { createdAt: "desc" }, select: { id: true } }),
    db.audience.findMany({ where: { clientId: v.clientId, status: "active", ...(v.access ? { companyId: { in: v.companyIds } } : {}), destinations: { some: { status: { not: "paused" } } } }, orderBy: { name: "asc" }, select: { id: true, name: true, size: true } }),
  ]);
  const results = await Promise.all(exps.map((e) => experimentResult(e.id)));

  return (
    <>
      <PageHeader title="Incrementality experiments" sub="Attributed results say who got credit; a holdout says what the ads added">
      </PageHeader>
      <RevenueNav active="/revenue/experiments" />
      <div className="mb-4 space-y-3">
        {results.map((r) => {
          const e = r.experiment;
          return (
            <div key={e.id} className="card text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="font-semibold">{e.name}</div>
                  <div className="text-xs text-muted">Audience <Link className="underline" href={`/customers/audiences/${e.audienceId}`}>{e.audience.name}</Link> · {e.holdoutPct}% held out · measuring {EVENT_LABEL[e.metric] ?? e.metric} · {e.status === "running" ? `running ${r.days} days` : `stopped after ${r.days} days`}</div>
                </div>
                {edit && e.status === "running" && <form action={stopExperimentAction}><input type="hidden" name="id" value={e.id} /><ConfirmButton className="btn-ghost" message="Stop the experiment? The holdout group goes back into the synced audience.">Stop</ConfirmButton></form>}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-4">
                <div><div className="text-xs text-muted">Advertised to</div><div className="font-semibold tabular-nums">{pct(r.treated.rate)}</div><div className="text-xs text-muted">{r.treated.k} of {r.treated.n}</div></div>
                <div><div className="text-xs text-muted">Held out</div><div className="font-semibold tabular-nums">{pct(r.holdout.rate)}</div><div className="text-xs text-muted">{r.holdout.k} of {r.holdout.n}</div></div>
                <div><div className="text-xs text-muted">Difference (95% range)</div><div className="font-semibold tabular-nums">{r.diff >= 0 ? "+" : ""}{pct(r.diff)} </div><div className="text-xs text-muted">{pct(r.low)} to {pct(r.high)}{r.relative != null ? ` · ${r.relative >= 0 ? "+" : ""}${Math.round(r.relative * 100)}% relative` : ""}</div></div>
                <div><div className="text-xs text-muted">Incremental {EVENT_LABEL[e.metric]?.toLowerCase() ?? e.metric}</div><div className="font-semibold tabular-nums">{Math.round(r.incremental)}</div><div className="text-xs text-muted">p = {r.pValue.toFixed(3)}</div></div>
              </div>
              <p className={`mt-2 text-xs ${r.significant ? "text-good" : "text-muted"}`}>
                {!r.enough ? "Not enough data yet — needs at least 100 people in each group and 10 outcomes in total." : r.significant ? "Measured: the ads made a difference beyond chance for this audience." : "No difference beyond chance so far — the outcomes would likely have happened without these ads."}
              </p>
            </div>
          );
        })}
        {!results.length && <div className="card text-sm text-muted">No experiments yet.</div>}
      </div>
      {edit && (
        <div className="card text-sm">
          <h2 className="mb-1 font-semibold">Start a holdout experiment</h2>
          <p className="mb-3 text-xs text-muted">Pick an audience that is synced to an ad account and used in a campaign. A random share of its members is kept out of the platforms for the whole test (and removed from the platform copy now); compare what each group does afterwards. Run it for at least the usual time to the outcome (2–6 weeks for meetings, longer for sales). Held-out people can still see your other campaigns — the result is the effect of this audience&apos;s ads.</p>
          {audiences.length ? (
            <form action={createExperimentAction} className="flex flex-wrap items-end gap-3">
              <label><span className="mb-1 block text-xs text-muted">Audience</span><select className="input" name="audienceId">{audiences.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.size.toLocaleString()})</option>)}</select></label>
              <label><span className="mb-1 block text-xs text-muted">Measure</span><select className="input" name="metric" defaultValue="meeting_booked">{METRICS.map((m) => <option key={m} value={m}>{EVENT_LABEL[m]}</option>)}</select></label>
              <label><span className="mb-1 block text-xs text-muted">Hold out</span><select className="input" name="holdoutPct" defaultValue="10">{[5, 10, 15, 20, 30, 50].map((p) => <option key={p} value={p}>{p}%</option>)}</select></label>
              <label className="min-w-48 flex-1"><span className="mb-1 block text-xs text-muted">Name (optional)</span><input className="input" name="name" /></label>
              <button className="btn">Start</button>
            </form>
          ) : <p className="text-xs text-muted">First sync an audience to an ad account (Customers → Audiences).</p>}
        </div>
      )}
    </>
  );
}
