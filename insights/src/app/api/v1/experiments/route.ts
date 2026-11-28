import { db } from "@/lib/db";
import { apiContext, apiError, audit, body, ok } from "@/modules/api/http";
import { experimentBody, serial } from "@/modules/api/revenue";
import { syncDestination } from "@/modules/activation/sync";
import { experimentResult } from "@/modules/revenue/experiments";

export async function GET(req: Request) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const list = await db.experiment.findMany({ where: { clientId: ctx.clientId, ...(ctx.companyIds ? { audience: { companyId: { in: ctx.companyIds } } } : {}) }, orderBy: { createdAt: "desc" }, select: { id: true } });
  return ok({ items: await Promise.all(list.map(async (e) => serial(await experimentResult(e.id)))) });
}

export async function POST(req: Request) {
  const ctx = await apiContext(req, "write", "revenue");
  if (ctx instanceof Response) return ctx;
  const b = await body(req, experimentBody);
  if (b instanceof Response) return b;
  const a = await db.audience.findFirst({ where: { id: b.audience_id, clientId: ctx.clientId, ...(ctx.companyIds ? { companyId: { in: ctx.companyIds } } : {}) } });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  if (await db.experiment.count({ where: { audienceId: a.id, status: "running" } })) return apiError(409, "already_running", "This audience already has a running experiment.");
  const e = await db.experiment.create({ data: { clientId: ctx.clientId, audienceId: a.id, name: b.name ?? `${a.name} — holdout ${b.holdout_pct}%`, holdoutPct: b.holdout_pct, metric: b.metric, createdById: ctx.userId } });
  for (const d of await db.audienceDestination.findMany({ where: { audienceId: a.id, status: { not: "paused" } }, select: { id: true } })) await syncDestination(d.id);
  await audit(ctx, "experiment.create", e.id, { audience: a.id });
  return ok(serial(await experimentResult(e.id)), 201);
}
