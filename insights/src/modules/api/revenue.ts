import { z } from "zod";
import { db } from "@/lib/db";
import { MODELS } from "@/modules/revenue/attribution";
import { DIMS, type RevenueScope } from "@/modules/revenue/report";
import type { ApiCtx } from "./http";
import type { experimentResult } from "@/modules/revenue/experiments";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const revenueQuery = z.object({
  model: z.enum(MODELS).default("last"), by: z.enum(DIMS).default("platform"),
  from: day.optional(), to: day.optional(), company_id: z.string().optional(), currency: z.string().length(3).optional(),
});

/** The accounts and currency an API caller may report on. */
export async function revenueScope(ctx: ApiCtx, q: z.infer<typeof revenueQuery>): Promise<{ scope: RevenueScope; range: { from: string; to: string } }> {
  const client = await db.client.findUniqueOrThrow({ where: { id: ctx.clientId }, select: { reportingCurrency: true } });
  const companies = q.company_id ? [q.company_id].filter((c) => !ctx.companyIds || ctx.companyIds.includes(c)) : ctx.companyIds;
  const accounts = await db.adAccount.findMany({ where: { connection: { clientId: ctx.clientId }, enabled: true, ...(companies ? { companyId: { in: companies } } : {}) }, select: { id: true } });
  const to = q.to ?? new Date().toISOString().slice(0, 10);
  const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  return { scope: { clientId: ctx.clientId, accountIds: accounts.map((a) => a.id), currency: (q.currency ?? client.reportingCurrency).toUpperCase(), reportingCurrency: client.reportingCurrency, whole: !companies }, range: { from, to } };
}

export const experimentBody = z.object({
  audience_id: z.string(), metric: z.enum(["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"]), holdout_pct: z.number().int().min(5).max(50).default(10), name: z.string().max(120).optional(),
});

export function serial(r: Awaited<ReturnType<typeof experimentResult>>) {
  const { experiment: e, ...rest } = r;
  return { id: e.id, name: e.name, audienceId: e.audienceId, metric: e.metric, holdoutPct: e.holdoutPct, status: e.status, startedAt: e.startedAt, endedAt: e.endedAt, kind: "measured incremental", ...rest };
}
