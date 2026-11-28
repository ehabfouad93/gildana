import { exportCustomer } from "@/lib/governance";
import { apiContext, apiError, audit, ok } from "@/modules/api/http";
import { getCustomer } from "@/modules/customers/query";

/** Everything held about one person (access request). Needs the pii scope. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "pii");
  if (ctx instanceof Response) return ctx;
  const c = await getCustomer(ctx, (await params).id);
  if (!c) return apiError(404, "not_found", "No such customer in this workspace.");
  const data = await exportCustomer(ctx.clientId, c.id);
  await audit(ctx, "customers.export", c.id);
  return new Response(JSON.stringify(data, null, 2), { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="customer-${c.id}.json"`, "cache-control": "no-store" } });
}
