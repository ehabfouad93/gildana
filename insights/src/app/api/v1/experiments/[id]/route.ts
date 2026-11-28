import { db } from "@/lib/db";
import { apiContext, apiError, ok } from "@/modules/api/http";
import { experimentResult } from "@/modules/revenue/experiments";
import { serial } from "@/modules/api/revenue";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const e = await db.experiment.findFirst({ where: { id: (await params).id, clientId: ctx.clientId } });
  return e ? ok(serial(await experimentResult(e.id))) : apiError(404, "not_found", "No such experiment in this workspace.");
}
