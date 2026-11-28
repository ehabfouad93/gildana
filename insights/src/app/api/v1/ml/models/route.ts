import { db } from "@/lib/db";
import { apiContext, ok } from "@/modules/api/http";

/** The workspace's outcome models: version, status, why, and validation on history they never saw. */
export async function GET(req: Request) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const models = await db.mlModel.findMany({ where: { clientId: ctx.clientId }, orderBy: [{ target: "asc" }, { version: "desc" }], select: { id: true, target: true, version: true, status: true, decision: true, trainedAt: true, examples: true, positives: true, features: true, metrics: true } });
  return ok({ items: models });
}
