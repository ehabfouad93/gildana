import { apiContext, apiError, ok } from "@/modules/api/http";
import { revenueQuery, revenueScope } from "@/modules/api/revenue";
import { ratios, revenueReport } from "@/modules/revenue/report";

/** Spend joined to attributed outcomes by platform, campaign, ad set, ad, project, channel or month. */
export async function GET(req: Request) {
  const ctx = await apiContext(req, "read", "revenue");
  if (ctx instanceof Response) return ctx;
  const q = revenueQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) return apiError(400, "invalid_query", q.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const { scope, range } = await revenueScope(ctx, q.data);
  const r = await revenueReport(scope, range, q.data.model, q.data.by);
  return ok({
    model: q.data.model, by: q.data.by, range, currency: scope.currency, kind: "attributed",
    note: "Credit assigned by the chosen attribution model, not experimentally measured incrementality (see /experiments).",
    rows: r.rows.map((x) => ({ ...x, ...ratios(x) })), total: { ...r.total, ...ratios(r.total) },
  });
}
