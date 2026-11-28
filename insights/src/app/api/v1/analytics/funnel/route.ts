import { apiContext, apiError, ok } from "@/modules/api/http";
import { revenueQuery, revenueScope } from "@/modules/api/revenue";
import { ratios, revenueReport } from "@/modules/revenue/report";

/** Leads → qualified → meetings → attended → reservations → sales, with costs and conversion between steps. */
export async function GET(req: Request) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const q = revenueQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return apiError(400, "invalid_query", q.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const { scope, range } = await revenueScope(ctx, q.data);
  const t = (await revenueReport(scope, range, q.data.model, "platform")).total;
  const steps = [["leads", t.leads], ["qualified", t.qualified], ["meetings_booked", t.meetings], ["meetings_attended", t.attended], ["reservations", t.reservations], ["sales", t.purchases]] as const;
  return ok({
    model: q.data.model, range, currency: scope.currency, spend: t.spend, revenue: t.revenue,
    steps: steps.map(([step, n], i) => ({ step, count: n, fromPrevious: i && steps[i - 1][1] ? n / steps[i - 1][1] : null, costEach: t.spend && n ? t.spend / n : null })),
    ...ratios(t),
  });
}
