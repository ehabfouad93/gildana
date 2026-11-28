import { db } from "@/lib/db";
import { calibrated, contributions, rawScore, sigmoid, type Gbm } from "./gbm";
import { FEATURES, featureVector, RANK, scoresFor, stageAt, type PersonHistory } from "./features";
import { loadHistories } from "./data";

/** Scores customers with the workspace's active models and explains each score. Worker-safe. */

type Active = { id: string; target: string; model: Gbm; cal: { a: number; b: number } };
const cache = new Map<string, { at: number; models: Active[] }>();

export async function activeModels(clientId: string): Promise<Active[]> {
  const hit = cache.get(clientId);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.models;
  const rows = await db.mlModel.findMany({ where: { clientId, status: "active" }, select: { id: true, target: true, model: true, calibration: true } });
  const models = rows.map((r) => ({ id: r.id, target: r.target, model: r.model as unknown as Gbm, cal: r.calibration as { a: number; b: number } }));
  cache.set(clientId, { at: Date.now(), models });
  return models;
}
export const forgetModels = (clientId: string) => cache.delete(clientId);

export type Factor = { label: string; points: number };

/** Probability and the factors that move it most (in percentage points). Pure. */
export function explain(m: Active, x: number[]): { probability: number; factors: Factor[] } {
  const raw = rawScore(m.model, x);
  const p = calibrated(raw, m.cal);
  const { contrib } = contributions(m.model, x);
  const factors = contrib.map((c, j) => ({ j, points: Math.round((p - sigmoid(m.cal.a * (raw - c) + m.cal.b)) * 100) }))
    .filter((f) => f.points !== 0)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, 5)
    .map((f) => ({ label: FEATURES[f.j].label(x[f.j]), points: f.points }));
  return { probability: p, factors };
}

export function scorePerson(h: PersonHistory & { stage: string }, models: Active[], now = new Date()) {
  // People marked lost aren't scored; everyone else by the furthest stage they reached (a cold lead is still a lead).
  if (h.stage === "lost") return [];
  const stage = RANK[stageAt(h.events, new Date(+now + 1))];
  if (!stage) return [];
  const x = featureVector(h, now);
  return scoresFor(stage).flatMap((t) => {
    const m = models.find((mm) => mm.target === t.key);
    return m ? [{ target: t.key, modelId: m.id, ...explain(m, x) }] : [];
  });
}

async function save(clientId: string, ids: string[], scored: Map<string, ReturnType<typeof scorePerson>>) {
  await db.customerScore.deleteMany({ where: { customerId: { in: ids } } });
  const rows = [...scored.entries()].flatMap(([customerId, list]) => list.map((s) => ({ customerId, target: s.target, probability: Math.round(s.probability * 1000) / 1000, modelId: s.modelId, factors: s.factors })));
  for (let i = 0; i < rows.length; i += 5000) await db.customerScore.createMany({ data: rows.slice(i, i + 5000) });
  const purchase = ids.map((id) => scored.get(id)?.find((s) => s.target === "purchase")?.probability ?? null);
  for (let i = 0; i < ids.length; i += 5000) {
    const part = ids.slice(i, i + 5000), probs = purchase.slice(i, i + 5000);
    await db.$executeRaw`UPDATE "Customer" c SET "purchaseProb" = v.p FROM unnest(${part}::text[], ${probs}::float8[]) AS v(id, p) WHERE c.id = v.id AND c."clientId" = ${clientId}`;
  }
}

export async function scoreWorkspace(clientId: string): Promise<number> {
  const models = await activeModels(clientId);
  const hist = await loadHistories(clientId);
  const scored = new Map<string, ReturnType<typeof scorePerson>>();
  for (const [id, h] of hist) scored.set(id, models.length ? scorePerson(h, models) : []);
  await save(clientId, [...hist.keys()], scored);
  return hist.size;
}

/** One person, after their profile changed. */
export async function scoreCustomer(clientId: string, customerId: string) {
  const models = await activeModels(clientId);
  if (!models.length) return;
  const h = (await loadHistories(clientId, [customerId])).get(customerId);
  if (!h) return;
  await save(clientId, [customerId], new Map([[customerId, scorePerson(h, models)]]));
}
