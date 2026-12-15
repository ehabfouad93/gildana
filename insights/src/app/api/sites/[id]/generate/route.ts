import { db } from "@/lib/db";
import { canUse, getViewer, visibleCompanies } from "@/lib/tenancy";
import { siteForClient } from "@/lib/web";
import { GENERATED, generate, generatorInputs, type GeneratedFile } from "@/modules/sites/generate";

/** Generated sitemap.xml / robots.txt / llms.txt / JSON-LD, shown or downloaded (?download=1). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await getViewer();
  const ok = v?.clientId && canUse(v, "sites") ? await siteForClient(v.clientId, id, visibleCompanies(v)) : null;
  if (!ok) return new Response("Not found", { status: 404 });
  const site = await db.site.findUniqueOrThrow({ where: { id }, include: { company: { select: { name: true } } } });
  const u = new URL(req.url);
  const file = (u.searchParams.get("file") ?? "") as GeneratedFile;
  if (!(file in GENERATED)) return new Response("Unknown file", { status: 400 });
  const body = generate(file, await generatorInputs(site), Object.fromEntries(u.searchParams));
  const type = file === "sitemap" ? "application/xml" : "text/plain";
  return new Response(body, { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", ...(u.searchParams.get("download") ? { "content-disposition": `attachment; filename="${GENERATED[file].replace(".jsonld.html", ".html")}"` } : {}) } });
}
