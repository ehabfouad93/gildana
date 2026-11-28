import { db } from "@/lib/db";
import { audienceWhere, serialise } from "@/modules/api/audiences";
import { apiContext, apiError, ok } from "@/modules/api/http";
import { syncDestination } from "@/modules/activation/sync";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id), include: { destinations: { where: { status: { not: "paused" } } } } });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  for (const d of a.destinations) await syncDestination(d.id);
  return ok(await serialise(a.id));
}
