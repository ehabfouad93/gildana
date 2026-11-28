import { db } from "@/lib/db";
import { activateBody, audienceWhere, serialise } from "@/modules/api/audiences";
import { apiContext, apiError, audit, body, ok } from "@/modules/api/http";
import { addDestination, syncDestination } from "@/modules/activation/sync";

/** Starts syncing the audience to an ad account (Meta custom audience, Google Customer Match, TikTok custom audience). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id) });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  const b = await body(req, activateBody);
  if (b instanceof Response) return b;
  try {
    const d = await addDestination(ctx.clientId, a.id, b.account_id, ctx.userId);
    await syncDestination(d.id);
    await audit(ctx, "audience.activate", a.id, { account: b.account_id });
    return ok(await serialise(a.id));
  } catch (e) {
    return apiError(422, "not_activated", (e as Error).message);
  }
}
