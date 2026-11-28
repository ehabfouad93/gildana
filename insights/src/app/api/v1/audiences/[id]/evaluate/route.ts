import { db } from "@/lib/db";
import { audienceWhere } from "@/modules/api/audiences";
import { apiContext, apiError, ok } from "@/modules/api/http";
import { evaluateAudience } from "@/modules/audiences/evaluate";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id) });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  return ok(await evaluateAudience(a.id));
}
