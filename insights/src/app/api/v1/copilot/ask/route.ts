import { z } from "zod";
import { apiContext, apiError, body, ok } from "@/modules/api/http";
import { answer } from "@/lib/copilot";

const ask = z.object({
  question: z.string().min(1).max(1000),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(10).optional(),
  days: z.enum(["7", "14", "30", "90"]).optional(), from: z.string().optional(), to: z.string().optional(), company_id: z.string().optional(),
});

/** The marketing copilot: an answer from this workspace's data, with links to the evidence and suggested to-dos. */
export async function POST(req: Request) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const b = await body(req, ask);
  if (b instanceof Response) return b;
  const r = await answer({ clientId: ctx.clientId, access: ctx.companyIds ? { companyIds: ctx.companyIds, accountIds: [] } : null, companyIds: ctx.companyIds, customers: true }, b.question, b.history ?? [], { days: b.days, from: b.from, to: b.to, company: b.company_id });
  return r.ok ? ok(r) : apiError(422, "not_answered", r.text);
}
