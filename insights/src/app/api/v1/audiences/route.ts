import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audienceBody, audienceWhere, serialise } from "@/modules/api/audiences";
import { apiContext, apiError, audit, body, ok } from "@/modules/api/http";
import { evaluateAudience } from "@/modules/audiences/evaluate";
import { referencedAudiences } from "@/modules/audiences/rules";

export async function GET(req: Request) {
  const ctx = await apiContext(req, "read");
  if (ctx instanceof Response) return ctx;
  const list = await db.audience.findMany({ where: audienceWhere(ctx), orderBy: { updatedAt: "desc" }, take: 200, select: { id: true } });
  return ok({ items: await Promise.all(list.map((a) => serialise(a.id))) });
}

export async function POST(req: Request) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const b = await body(req, audienceBody);
  if (b instanceof Response) return b;
  if (b.company_id && !(await db.company.findFirst({ where: { id: b.company_id, clientId: ctx.clientId, ...(ctx.companyIds ? { id: { in: ctx.companyIds } } : {}) } }))) return apiError(400, "invalid_company", "company_id is not a company of this workspace.");
  if (ctx.companyIds && !b.company_id) return apiError(400, "company_required", "Your access is limited to some companies: send company_id.");
  const refs = referencedAudiences(b.rule);
  if (refs.length && (await db.audience.count({ where: { id: { in: refs }, clientId: ctx.clientId } })) !== new Set(refs).size) return apiError(400, "invalid_rule", "A referenced audience doesn't exist.");
  const a = await db.audience.create({ data: { clientId: ctx.clientId, companyId: b.company_id ?? null, name: b.name, description: b.description ?? "", rule: b.rule as unknown as Prisma.InputJsonValue, consentPurpose: b.consent_purpose ?? "ads", createdById: ctx.userId } });
  await evaluateAudience(a.id);
  await audit(ctx, "audience.create", a.id, { name: b.name });
  return ok(await serialise(a.id), 201);
}
