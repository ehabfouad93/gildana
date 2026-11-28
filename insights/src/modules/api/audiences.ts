import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { groupSchema } from "@/modules/audiences/rules";
import type { ApiCtx } from "./http";

/** /api/v1/audiences helpers: tenancy-checked lookups and the serialised shape. */

export const audienceBody = z.object({
  name: z.string().min(1).max(100), description: z.string().max(500).optional(), company_id: z.string().optional(),
  rule: groupSchema.describe("Rule tree: { op: 'and'|'or', not?, items: [condition | group] }. See the Customers → Audiences builder for every condition kind."),
  consent_purpose: z.enum(["ads", "marketing"]).optional(),
});
export const audiencePatch = audienceBody.partial().extend({ status: z.enum(["active", "paused"]).optional() });
export const activateBody = z.object({ account_id: z.string().min(1).describe("Ad account id (Meta, Google or TikTok) from this workspace.") });

export const audienceWhere = (ctx: ApiCtx, id?: string): Prisma.AudienceWhereInput => ({
  clientId: ctx.clientId, ...(id ? { id } : {}), ...(ctx.companyIds ? { companyId: { in: ctx.companyIds } } : {}),
});

export async function serialise(id: string) {
  const a = await db.audience.findUniqueOrThrow({ where: { id }, include: { destinations: { include: { account: { select: { name: true } } } } } });
  return {
    id: a.id, name: a.name, description: a.description, status: a.status, size: a.size, rule: a.rule, companyId: a.companyId, journeyId: a.journeyId, lastEvaluatedAt: a.lastEvaluatedAt,
    destinations: a.destinations.map((d) => ({
      id: d.id, platform: d.platform, accountId: d.accountId, account: d.account.name, status: d.status, externalId: d.externalId || null, sent: d.sentCount,
      // Only what the platform reported.
      matched: d.matchedLow != null ? { low: d.matchedLow, high: d.matchedHigh, reportedBy: d.platform.toLowerCase(), note: d.matchNote } : null, matchNote: d.matchNote || null,
      lastSyncAt: d.lastSyncAt, lastError: d.lastError || null,
    })),
  };
}
