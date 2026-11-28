import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { predict as transition, signalCounts, type Cell } from "@/modules/predict/model";
import { auc, brier, calibrated, calibrationBins, deciles, logLoss, platt, rawScore, train } from "./gbm";
import { examples, FEATURES, RANK, stageAt, TARGETS, type TargetKey } from "./features";
import { loadHistories } from "./data";

/**
 * Trains one model per outcome for a workspace, validates it on the newest
 * 20 % of examples (time split — the model never sees the period it is judged
 * on) and puts it in use only when it is clearly better than the transition
 * table already in use. Worker-safe.
 */

export const MIN_POSITIVES = 50;
export const MIN_AUC = 0.6;

/** Whether a trained model should replace the current method. Pure. */
export const MIN_VALIDATION = 15;

export function decide(m: { positives: number; auc: number; baselineAuc: number; validationPositives: number; validationNegatives: number }): { use: boolean; why: string } {
  if (m.validationPositives < MIN_VALIDATION || m.validationNegatives < MIN_VALIDATION)
    return { use: false, why: `Can't be checked yet: the most recent period has ${m.validationPositives} ${m.validationPositives === 1 ? "person" : "people"} who reached this outcome and ${m.validationNegatives} who didn't (${MIN_VALIDATION} of each needed to judge the model on data it never saw).` };
  if (m.positives < MIN_POSITIVES) return { use: false, why: `Only ${m.positives} people reached this outcome in the training data; ${MIN_POSITIVES} are needed.` };
  if (m.auc < MIN_AUC) return { use: false, why: `Ranking quality (AUC ${m.auc.toFixed(2)}) is below ${MIN_AUC} — not reliable enough.` };
  if (m.auc < m.baselineAuc + 0.01) return { use: false, why: `Not better than the simpler stage-based estimate already in use (AUC ${m.auc.toFixed(2)} vs ${m.baselineAuc.toFixed(2)}).` };
  return { use: true, why: `Ranks people better than the stage-based estimate (AUC ${m.auc.toFixed(2)} vs ${m.baselineAuc.toFixed(2)}) on the newest 20% of history it never saw.` };
}

export async function trainWorkspace(clientId: string): Promise<{ target: string; status: string; auc?: number; why: string }[]> {
  const now = new Date();
  const people = [...(await loadHistories(clientId)).values()];
  const cells = ((await db.predictionModel.findFirst({ where: { clientId }, orderBy: { trainedAt: "desc" }, select: { cells: true } }))?.cells ?? []) as unknown as Cell[];
  const results: { target: string; status: string; auc?: number; why: string }[] = [];

  for (const target of TARGETS) {
    const rows = people.flatMap((h) => examples(h, target, now).map((e) => ({ ...e, h })));
    rows.sort((a, b) => +a.at - +b.at);
    const positives = rows.filter((r) => r.y).length;
    const version = ((await db.mlModel.findFirst({ where: { clientId, target: target.key }, orderBy: { version: "desc" }, select: { version: true } }))?.version ?? 0) + 1;
    if (rows.length < 200 || positives < 20) {
      results.push({ target: target.key, status: "skipped", why: `Not enough history yet (${rows.length} examples, ${positives} reached it).` });
      continue;
    }
    const cut = Math.floor(rows.length * 0.8);
    const tr = rows.slice(0, cut), va = rows.slice(cut);
    const { model, gain } = train(tr.map((r) => r.x), tr.map((r) => r.y), { trees: 120, depth: 3, lr: 0.08, minLeaf: Math.max(10, Math.round(tr.length / 200)) });
    const raw = va.map((r) => rawScore(model, r.x));
    const yv = va.map((r) => r.y);
    const cal = platt(raw, yv);
    const p = raw.map((s) => calibrated(s, cal));
    // The method in use today, on the same people: the transition table's estimate for their stage and signals.
    const base = va.map((r) => {
      const stage = RANK[stageAt(r.h.events, r.at)] ?? "lead";
      const t = transition(cells, stage, signalCounts([...r.h.events, ...r.h.visits.map((v) => ({ type: "visit", at: v }))].filter((e) => +e.at < +r.at), r.at));
      return t.probability != null && t.next === target.key ? t.probability : 0;
    });
    const m = { auc: auc(p, yv), baselineAuc: auc(base, yv), logLoss: logLoss(p, yv), brier: brier(p, yv) };
    const vPos = yv.filter(Boolean).length;
    const d = decide({ positives, ...m, validationPositives: vPos, validationNegatives: yv.length - vPos });
    const totalGain = gain.reduce((a, b) => a + b, 0) || 1;
    const metrics = {
      ...m, deciles: deciles(p, yv), calibration: calibrationBins(p, yv), validationFrom: va[0].at, validationExamples: va.length, validationPositives: yv.filter(Boolean).length,
      importance: FEATURES.map((f, i) => ({ key: f.key, share: gain[i] / totalGain })).sort((a, b) => b.share - a.share).slice(0, 10),
      horizonDays: target.horizon,
    };
    await db.$transaction(async (tx) => {
      if (d.use) await tx.mlModel.updateMany({ where: { clientId, target: target.key, status: "active" }, data: { status: "retired" } });
      await tx.mlModel.create({
        data: {
          clientId, target: target.key, version, status: d.use ? "active" : "candidate", decision: d.why, examples: rows.length, positives,
          features: FEATURES.map((f) => f.key), model: model as unknown as Prisma.InputJsonValue, calibration: cal, metrics: JSON.parse(JSON.stringify(metrics)),
        },
      });
    });
    // Keep the last 10 versions per outcome.
    const old = await db.mlModel.findMany({ where: { clientId, target: target.key, status: { not: "active" } }, orderBy: { version: "desc" }, skip: 10, select: { id: true } });
    if (old.length) await db.mlModel.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    results.push({ target: target.key, status: d.use ? "active" : "candidate", auc: m.auc, why: d.why });
  }
  return results;
}

export const targetLabel = (k: string) => TARGETS.find((t) => t.key === (k as TargetKey))?.label ?? k;
