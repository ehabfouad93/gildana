import { db } from "@/lib/db";
import { canEdit, canUse, getViewer, visibleCompanies } from "@/lib/tenancy";
import { siteForClient } from "@/lib/web";
import { saveBotLog } from "@/modules/sites/bot-log-store";

/** Upload of a web server access log from the GEO page (body = the file). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await getViewer();
  const ok = v?.clientId && canUse(v, "sites") && canEdit(v) ? await siteForClient(v.clientId, id, visibleCompanies(v)) : null;
  if (!ok) return Response.json({ error: "Not found" }, { status: 404 });
  const site = await db.site.findUniqueOrThrow({ where: { id }, select: { id: true, path: true } });
  try {
    return Response.json(await saveBotLog(site, req));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
