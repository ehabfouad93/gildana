import { db } from "@/lib/db";
import { audienceWhere, serialise } from "@/modules/api/audiences";
import { apiContext, apiError, ok } from "@/modules/api/http";

/** Size, movement and what members did after entering (attributed — not a measured lift). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "read");
  if (ctx instanceof Response) return ctx;
  const a = await db.audience.findFirst({ where: audienceWhere(ctx, (await params).id) });
  if (!a) return apiError(404, "not_found", "No such audience in this workspace.");
  const week = new Date(Date.now() - 7 * 864e5);
  const [entered, left, outcomes] = await Promise.all([
    db.audienceMember.count({ where: { audienceId: a.id, enteredAt: { gte: week }, leftAt: null } }),
    db.audienceMember.count({ where: { audienceId: a.id, leftAt: { gte: week } } }),
    db.$queryRaw<{ type: string; n: bigint }[]>`
      SELECT e.type, count(DISTINCT e."customerId") AS n FROM "AudienceMember" m
      JOIN "CustomerEvent" e ON e."customerId" = m."customerId" AND e."occurredAt" >= m."enteredAt"
      WHERE m."audienceId" = ${a.id} AND e.type IN ('lead', 'crm_lead', 'qualified', 'meeting_booked', 'meeting_attended', 'reservation', 'purchase') GROUP BY 1`,
  ]);
  return ok({
    ...(await serialise(a.id)),
    last7Days: { entered, left },
    afterEntering: { kind: "attributed", note: "People who did this after entering the audience; not an experimentally measured incremental effect.", ...Object.fromEntries(outcomes.map((o) => [o.type, Number(o.n)])) },
  });
}
