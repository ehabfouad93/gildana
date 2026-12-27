import { retrainModelsAction } from "@/app/actions/revenue";
import { RevenueNav } from "@/components/revenue-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, requireModule } from "@/lib/tenancy";
import { FEATURES, TARGETS } from "@/modules/ml/features";
import { MIN_AUC, MIN_POSITIVES, MIN_VALIDATION } from "@/modules/ml/train";

export const metadata = { title: "Prediction models" };

type Metrics = {
  auc: number; baselineAuc: number; logLoss: number; brier: number; validationExamples: number; validationPositives: number; validationFrom: string; horizonDays: number;
  deciles: { decile: number; n: number; rate: number; lift: number | null }[];
  calibration: { from: number; to: number; n: number; predicted: number | null; actual: number | null }[];
  importance: { key: string; share: number }[];
};
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`);
const featureName = (k: string) => ({ days_known: "Time since first seen", stage_rank: "Stage reached", days_in_stage: "Days at the stage", payment_plan_7d: "Payment plan views (7 d)", payment_plan_30d: "Payment plan views (30 d)", price_30d: "Price views", unit_30d: "Unit views", project_30d: "Project page views", brochure_30d: "Brochure downloads", video_30d: "Video views", wa_click_30d: "WhatsApp clicks", call_click_30d: "Call clicks", visits_7d: "Website visits (7 d)", visits_30d: "Website visits (30 d)", wa_in_30d: "WhatsApp messages", wa_pricing_30d: "Price questions on WhatsApp", wa_visit_30d: "Visit requests on WhatsApp", wa_first_reply_min: "First WhatsApp reply time", no_shows: "Missed meetings", lost_before: "Marked lost before", lead_meta: "Meta lead", lead_tiktok: "TikTok lead", lead_other: "Other platform lead", has_email: "Gave an email", budget_ratio: "Budget vs prices" } as Record<string, string>)[k] ?? k;

/** The workspace's outcome models: what each predicts, how well it does on history it never saw, and whether it is in use. */
export default async function Models() {
  const v = await requireModule("revenue");
  const models = await db.mlModel.findMany({ where: { clientId: v.clientId }, orderBy: [{ target: "asc" }, { version: "desc" }], select: { id: true, target: true, version: true, status: true, decision: true, trainedAt: true, examples: true, positives: true, metrics: true } });
  const scored = await db.customerScore.groupBy({ by: ["target"], where: { customer: { clientId: v.clientId } }, _count: true, _avg: { probability: true } });

  return (
    <>
      <PageHeader title="Prediction models" sub={`Trained nightly on your own CRM outcomes (${FEATURES.length} signals per person); put in use only when they beat the simpler stage-based estimate on recent history they never saw`}>
        {canEdit(v) && <form action={retrainModelsAction}><button className="btn-ghost">Retrain now</button></form>}
      </PageHeader>
      <RevenueNav active="/revenue/models" />
      <div className="space-y-4">
        {TARGETS.map((t) => {
          const versions = models.filter((m) => m.target === t.key);
          const active = versions.find((m) => m.status === "active");
          const latest = versions[0];
          const show = active ?? latest;
          const m = show?.metrics as Metrics | undefined;
          const s = scored.find((x) => x.target === t.key);
          return (
            <div key={t.key} className="card text-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{t.label} <span className="text-xs font-normal text-muted">within {t.horizon} days · scored for people at: {t.from.join(", ").replace(/_/g, " ")}</span></h2>
                  <p className={`text-xs ${active ? "text-good" : "text-muted"}`}>{active ? `● In use: version ${active.version}, trained ${active.trainedAt.toISOString().slice(0, 10)} · ${s?._count ?? 0} people scored, average ${pct(s?._avg.probability)}` : "Not in use — profiles show the stage-based estimate instead."}</p>
                  {latest && <p className="mt-1 text-xs">{latest.status === "active" ? "" : `Latest training (v${latest.version}, ${latest.trainedAt.toISOString().slice(0, 10)}): `}{latest.decision}</p>}
                  {!latest && <p className="mt-1 text-xs text-muted">Not trained yet — it runs nightly once CRM outcomes arrive.</p>}
                </div>
                {m && (
                  <div className="grid grid-cols-3 gap-4 text-center">
                    <div><div className="text-xs text-muted">Ranking (AUC)</div><div className="text-lg font-semibold tabular-nums">{m.validationPositives ? m.auc.toFixed(2) : "—"}</div><div className="text-xs text-muted">{m.validationPositives ? `stage estimate ${m.baselineAuc.toFixed(2)}` : "nothing to check against yet"}</div></div>
                    <div><div className="text-xs text-muted">Checked on</div><div className="text-lg font-semibold tabular-nums">{m.validationExamples}</div><div className="text-xs text-muted">{m.validationPositives} reached it</div></div>
                    <div><div className="text-xs text-muted">Trained on</div><div className="text-lg font-semibold tabular-nums">{show!.examples}</div><div className="text-xs text-muted">{show!.positives} reached it</div></div>
                  </div>
                )}
              </div>
              {m && m.validationPositives > 0 && (
                <div className="mt-3 grid gap-4 xl:grid-cols-3">
                  <div className="min-w-0 overflow-x-auto">
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Top tenth vs the rest</h3>
                    <table className="tbl text-xs"><thead><tr><th>Group</th><th className="num">People</th><th className="num">Actually reached it</th><th className="num">× average</th></tr></thead>
                      <tbody>{m.deciles.slice(0, 5).map((d) => <tr key={d.decile}><td>{d.decile === 1 ? "Top 10%" : `${(d.decile - 1) * 10 + 1}–${d.decile * 10}%`}</td><td className="num">{d.n}</td><td className="num">{pct(d.rate)}</td><td className="num">{d.lift == null ? "—" : `${d.lift.toFixed(1)}×`}</td></tr>)}</tbody></table>
                  </div>
                  <div className="min-w-0 overflow-x-auto">
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Predicted vs what happened</h3>
                    <table className="tbl text-xs"><thead><tr><th>Predicted</th><th className="num">People</th><th className="num">Avg predicted</th><th className="num">Actual</th></tr></thead>
                      <tbody>{m.calibration.filter((c) => c.n).map((c) => <tr key={c.from}><td>{pct(c.from)}–{pct(c.to)}</td><td className="num">{c.n}</td><td className="num">{pct(c.predicted)}</td><td className="num">{pct(c.actual)}</td></tr>)}</tbody></table>
                  </div>
                  <div className="min-w-0">
                    <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">What it relies on</h3>
                    <ul className="space-y-1 text-xs">{m.importance.filter((i) => i.share > 0.005).map((i) => <li key={i.key} className="flex items-center gap-2"><span className="w-40 truncate">{featureName(i.key)}</span><span className="h-2 rounded bg-accent/70" style={{ width: `${Math.round(i.share * 120)}px` }} /><span className="tabular-nums text-muted">{Math.round(i.share * 100)}%</span></li>)}</ul>
                  </div>
                </div>
              )}
              {versions.length > 1 && (
                <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted">Versions</summary>
                  <ul className="mt-1 space-y-0.5">{versions.map((x) => <li key={x.id}>v{x.version} · {x.trainedAt.toISOString().slice(0, 10)} · {x.status} · AUC {(x.metrics as Metrics).auc?.toFixed(2) ?? "—"} — {x.decision}</li>)}</ul>
                </details>
              )}
            </div>
          );
        })}
        <div className="card text-xs text-muted">
          How it works: for each outcome, every person who reached the starting stage becomes an example (again 7, 14 and 30 days later if they hadn&apos;t moved on), described by what they had done until then — never anything after. Gradient-boosted decision trees are trained on the older 80% and judged on the newest 20%. A model is used only with at least {MIN_POSITIVES} people who reached the outcome, {MIN_VALIDATION} of each kind in the recent check, a ranking score (AUC) of {MIN_AUC} or more, and when it beats the stage-based estimate. Probabilities are calibrated so &ldquo;30%&rdquo; means about 3 in 10. Each person&apos;s score lists the signals that moved it most.
        </div>
      </div>
    </>
  );
}
