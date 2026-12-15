import { db } from "@/lib/db";
import { apiContext, apiError, audit } from "@/modules/api/http";
import { saveBotLog } from "@/modules/sites/bot-log-store";

/**
 * POST /api/v1/sites/{id}/access-log — send the web server's access log
 * (plain text or gzip) so AI crawler visits show on the GEO page, e.g. daily:
 *   curl -X POST -H "Authorization: Bearer gk_…" --data-binary @/var/log/nginx/access.log.1 https://…/api/v1/sites/{id}/access-log
 * Needs an API key with the "write" permission.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const { id } = await params;
  const site = await db.site.findFirst({ where: { id, company: { clientId: ctx.clientId }, ...(ctx.companyIds ? { companyId: { in: ctx.companyIds } } : {}) }, select: { id: true, path: true } });
  if (!site) return apiError(404, "not_found", "No such site.");
  try {
    const r = await saveBotLog(site, req);
    await audit(ctx, "sites.access_log", site.id, r);
    return Response.json(r);
  } catch (e) {
    return apiError(400, "bad_log", (e as Error).message);
  }
}
