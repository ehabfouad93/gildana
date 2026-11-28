import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audiencePatch, audienceWhere, serialise } from "@/modules/api/audiences";
import { apiContext, apiError, audit, body, ok } from "@/modules/api/http";
import { evaluateAudience } from "@/modules/audiences/evaluate";
import { referencedAudiences } from "@/modules/audiences/rules";

type P = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: P) {
  const ctx = await apiContext(req, "read");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id) });
  return a ? ok(await serialise(a.id)) : apiError(404, "not_found", "No such audience in this workspace.");
}

export async function PATCH(req: Request, { params }: P) {
  const ctx = await apiContext(req, "write");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id) });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  if (a.journeyId) return apiError(409, "managed", "This audience belongs to a journey; change the journey instead.");
  const b = await body(req, audiencePatch);
  if (b instanceof Response) return b;
  if (b.rule && referencedAudiences(b.rule).includes(a.id)) return apiError(400, "invalid_rule", "An audience can't refer to itself.");
  await db.audience.update({
    where: { id: a.id },
    data: { ...(b.name ? { name: b.name } : {}), ...(b.description != null ? { description: b.description } : {}), ...(b.rule ? { rule: b.rule as unknown as Prisma.InputJsonValue } : {}), ...(b.status ? { status: b.status } : {}), ...(b.consent_purpose ? { consentPurpose: b.consent_purpose } : {}) },
  });
  if (b.rule || b.status === "active") await evaluateAudience(a.id);
  await audit(ctx, "audience.update", a.id, { fields: Object.keys(b) });
  return ok(await serialise(a.id));
}
