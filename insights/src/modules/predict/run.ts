import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { forgetCells } from "@/modules/customers/service";
import { rebuildAttribution } from "@/modules/revenue/build";
import { trainWorkspace } from "@/modules/ml/train";
import { forgetModels, scoreWorkspace } from "@/modules/ml/score";
import { predict, signalCounts, train, LADDER, NEXT, type Cell, type History } from "./model";

/**
 * Trains the next-step table per workspace (nightly) and writes each customer's
 * prediction. Customers with the same stage and signals share one prediction,
 * so scoring is a handful of grouped updates. Worker-safe.
 */

const VERSION = "transitions-v1";
const DAY = 86_400_000;

/** Events per customer: timeline events plus identified website key actions and visits. */
async function histories(clientId: string, since: Date): Promise<Map<string, History>> {
  const out = new Map<string, History>();
  const push = (id: string, type: string, at: Date) => { const h = out.get(id) ?? { events: [] }; h.events.push({ type, at }); out.set(id, h); };
  const evs = await db.customerEvent.findMany({ where: { clientId, occurredAt: { gte: since }, customer: { mergedIntoId: null } }, select: { customerId: true, type: true, occurredAt: true } });
  for (const e of evs) push(e.customerId, e.type, e.occurredAt);
  const web = await db.$queryRaw<{ cid: string; type: string; at: Date }[]>`
    SELECT ci."customerId" AS cid, CASE WHEN te.type = 'form_submit' THEN 'form_submit' ELSE te.name END AS type, te.ts AS at
    FROM "CustomerIdentifier" ci
    JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
    JOIN "TrackEvent" te ON te."sessionId" = ts.id
    WHERE ci."clientId" = ${clientId} AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL AND te.ts >= ${since}
      AND (te.type = 'form_submit' OR (te.type IN ('custom', 'conversion') AND te.name IN ('payment_plan_view', 'price_view', 'unit_view', 'project_view', 'brochure_download', 'whatsapp_click', 'call_click', 'meeting_booking')))`;
  for (const w of web) push(w.cid, w.type, w.at);
  const visits = await db.$queryRaw<{ cid: string; at: Date }[]>`
    SELECT ci."customerId" AS cid, ts."startedAt" AS at FROM "CustomerIdentifier" ci
    JOIN "TrackSession" ts ON ts."siteId" = split_part(ci."visitorKey", ':', 1) AND ts."visitorId" = split_part(ci."visitorKey", ':', 2)
    WHERE ci."clientId" = ${clientId} AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL AND ts."startedAt" >= ${since}`;
  for (const v of visits) push(v.cid, "visit", v.at);
  return out;
}

export async function trainClient(clientId: string): Promise<{ cells: Cell[]; people: number }> {
  const now = new Date();
  const hist = await histories(clientId, new Date(now.getTime() - 730 * DAY));
  const cells = train([...hist.values()], now);
  await db.predictionModel.create({ data: { clientId, version: VERSION, windowDays: 30, people: hist.size, cells: cells as unknown as Prisma.InputJsonValue } });
  forgetCells(clientId);
  return { cells, people: hist.size };
}

/** Writes nextStep / nextProb / nextDays / nextWhy / nextAction for every live customer of the workspace. */
export async function scoreClient(clientId: string, cells: Cell[]) {
  const now = new Date();
  const recent = await histories(clientId, new Date(now.getTime() - 15 * DAY));
  const customers = await db.customer.findMany({ where: { clientId, mergedIntoId: null }, select: { id: true, stage: true } });
  const groups = new Map<string, { ids: string[]; data: Prisma.CustomerUpdateManyMutationInput }>();
  for (const c of customers) {
    const counts = signalCounts(recent.get(c.id)?.events ?? [], now);
    const p = predict(cells, c.stage, counts);
    const data: Prisma.CustomerUpdateManyMutationInput = p.probability == null
      ? { nextStep: p.next ?? "", nextProb: null, nextDays: null, nextWhy: { reason: p.reason }, nextAction: p.action }
      : { nextStep: p.next, nextProb: Math.round(p.probability * 1000) / 1000, nextDays: p.days, nextWhy: { evidence: p.evidence, signal: p.signal, n: p.n, model: VERSION }, nextAction: p.action };
    const key = JSON.stringify(data);
    const g = groups.get(key) ?? { ids: [], data };
    g.ids.push(c.id);
    groups.set(key, g);
  }
  for (const g of groups.values()) for (let i = 0; i < g.ids.length; i += 5000) await db.customer.updateMany({ where: { id: { in: g.ids.slice(i, i + 5000) } }, data: g.data });
  return customers.length;
}

/** Workspaces with customers whose model is older than a day (or missing). */
export async function predictDue(budgetMs = 30_000): Promise<number> {
  const started = Date.now();
  const clients = await db.client.findMany({ where: { active: true, customers: { some: {} } }, select: { id: true, predictions: { orderBy: { trainedAt: "desc" }, take: 1, select: { trainedAt: true } } } });
  let n = 0;
  for (const c of clients) {
    if (Date.now() - started > budgetMs) break;
    if (c.predictions[0] && Date.now() - c.predictions[0].trainedAt.getTime() < DAY) continue;
    const { cells } = await trainClient(c.id);
    await scoreClient(c.id, cells);
    // Attribution is rebuilt on the same nightly pass (outcomes and touches change with the CRM).
    await rebuildAttribution(c.id).catch((e) => console.error("[attribution]", c.id, (e as Error).message));
    // Models per outcome: retrained, validated and (if good enough) put in use; then everyone is rescored.
    await trainWorkspace(c.id).then(() => { forgetModels(c.id); return scoreWorkspace(c.id); }).catch((e) => console.error("[ml]", c.id, (e as Error).message));
    // Keep the last 10 versions.
    const old = await db.predictionModel.findMany({ where: { clientId: c.id }, orderBy: { trainedAt: "desc" }, skip: 10, select: { id: true } });
    if (old.length) await db.predictionModel.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
    n++;
  }
  return n;
}

export const PREDICTED_STAGES = LADDER.filter((s) => NEXT[s]);
