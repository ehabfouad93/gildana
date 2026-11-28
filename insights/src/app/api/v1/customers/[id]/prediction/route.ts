import { apiContext, apiError, ok } from "@/modules/api/http";
import { getCustomer } from "@/modules/customers/query";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "read");
  if (ctx instanceof Response) return ctx;
  const c = await getCustomer(ctx, (await params).id);
  if (!c) return apiError(404, "not_found", "No such customer in this workspace.");
  return ok({ customerId: c.id, stage: c.stage, ...c.next, model: "transitions-v1" });
}
