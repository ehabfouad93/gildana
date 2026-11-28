import "server-only";
import { db } from "@/lib/db";
import type { Range } from "@/lib/dates";
import { ratios, revenueReport, type RevRow } from "@/modules/revenue/report";
import { experimentResult } from "@/modules/revenue/experiments";
import { planWorkspace } from "@/modules/personalise/plan";
import { conversations, summary } from "@/modules/whatsapp/stats";

/**
 * The customer and revenue side of the copilot's data: CRM outcomes and their
 * attribution, audiences, experiments, WhatsApp, models and the people most
 * likely to buy — by id only (no names, phones or emails ever reach the AI).
 * Every block carries the in-app link that shows the same numbers.
 */

const r1 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const row = (r: RevRow) => { const x = ratios(r); return { name: r.label, spend: r1(r.spend), leads: r1(r.leads), qualified: r1(r.qualified), meetings: r1(r.meetings), attended: r1(r.attended), reservations: r1(r.reservations), sales: r1(r.purchases), revenue: r1(r.revenue), cost_per_qualified: r1(x.cpql), cost_per_meeting: r1(x.costPerMeeting), cac: r1(x.cac), roas: r1(x.roas) }; };

export async function copilotPack(v: { clientId: string; companyIds: string[] | null }, range: Range, currency: string, accountIds: string[]) {
  const client = await db.client.findUniqueOrThrow({ where: { id: v.clientId }, select: { reportingCurrency: true } });
  const s = { clientId: v.clientId, accountIds, currency, reportingCurrency: client.reportingCurrency, whole: !v.companyIds };
  const q = `from=${range.from}&to=${range.to}`;
  const [byPlatform, byPlatformLinear, byCampaign, byProject] = await Promise.all([
    revenueReport(s, range, "last", "platform"), revenueReport(s, range, "linear", "platform"), revenueReport(s, range, "last", "campaign"), revenueReport(s, range, "last", "project"),
  ]);

  const audScope = { clientId: v.clientId, journeyId: null, ...(v.companyIds ? { companyId: { in: v.companyIds } } : {}) };
  const audiences = await db.audience.findMany({ where: audScope, orderBy: { size: "desc" }, take: 25, select: { id: true, name: true, size: true } });
  const audOut = audiences.length ? await db.$queryRaw<{ aid: string; type: string; n: bigint }[]>`
    SELECT m."audienceId" AS aid, e.type, count(DISTINCT e."customerId") AS n FROM "AudienceMember" m
    JOIN "CustomerEvent" e ON e."customerId" = m."customerId" AND e."occurredAt" >= m."enteredAt"
    WHERE m."audienceId" = ANY(${audiences.map((a) => a.id)}) AND e.type IN ('qualified', 'meeting_booked', 'reservation', 'purchase') GROUP BY 1, 2` : [];
  const out = (aid: string, t: string) => Number(audOut.find((x) => x.aid === aid && x.type === t)?.n ?? 0);

  const exps = await db.experiment.findMany({ where: { clientId: v.clientId }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true } });
  const expRes = await Promise.all(exps.map((e) => experimentResult(e.id)));

  const since = new Date(Date.now() - 30 * 86_400_000);
  const wa = await db.customerEvent.findMany({ where: { clientId: v.clientId, occurredAt: { gte: since }, type: { in: ["whatsapp_in", "whatsapp_out", "whatsapp_pricing", "whatsapp_meeting_request"] }, ...(v.companyIds ? { customer: { companyId: { in: v.companyIds } } } : {}) }, select: { customerId: true, type: true, occurredAt: true, props: true }, take: 20_000 });
  const waSum = wa.length ? summary(conversations(wa.map((e) => ({ customerId: e.customerId, type: e.type, at: e.occurredAt, agent: ((e.props as Record<string, unknown>)?.agent as string) ?? null })))) : null;

  const models = await db.mlModel.findMany({ where: { clientId: v.clientId, status: { in: ["active", "candidate"] } }, orderBy: { trainedAt: "desc" }, take: 10, select: { target: true, status: true, decision: true, metrics: true } });
  const plan = await planWorkspace(v.clientId, v.companyIds);
  const actionCounts: Record<string, number> = {};
  for (const p of plan) actionCounts[p.action] = (actionCounts[p.action] ?? 0) + 1;
  const projects = new Map((await db.project.findMany({ where: { clientId: v.clientId }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const likely = plan.filter((p) => p.purchaseProb != null).sort((a, b) => (b.purchaseProb ?? 0) - (a.purchaseProb ?? 0)).slice(0, 30);
  const factors = new Map((await db.customerScore.findMany({ where: { customerId: { in: likely.map((p) => p.id) }, target: "purchase" }, select: { customerId: true, factors: true } })).map((f) => [f.customerId, f.factors as { label: string; points: number }[]]));

  return {
    note: "Attributed numbers give credit to touches (models: last touch, linear); measured incremental numbers come only from experiments.",
    currency, period: range,
    funnel: { ...row(byPlatform.total), link: `/revenue?${q}` },
    revenue_by_platform_last_touch: byPlatform.rows.map(row), revenue_by_platform_linear: byPlatformLinear.rows.map(row), link_revenue_by_platform: `/revenue?${q}&by=platform`,
    revenue_by_campaign_last_touch: byCampaign.rows.slice(0, 15).map((r) => ({ ...row(r), link: r.key.startsWith("~") ? null : `/campaigns/${r.key}` })), link_revenue_by_campaign: `/revenue?${q}&by=campaign`,
    revenue_by_project: byProject.rows.map(row), link_revenue_by_project: `/revenue?${q}&by=project`,
    audiences: audiences.map((a) => ({ name: a.name, people_now: a.size, after_entering: { qualified: out(a.id, "qualified"), meetings: out(a.id, "meeting_booked"), reservations: out(a.id, "reservation"), sales: out(a.id, "purchase") }, link: `/customers/audiences/${a.id}` })),
    experiments_measured_incremental: expRes.map((r) => ({ name: r.experiment.name, measures: r.experiment.metric, advertised_rate: r1(r.treated.rate * 100), holdout_rate: r1(r.holdout.rate * 100), difference_pct_points: r1(r.diff * 100), range_95: [r1(r.low * 100), r1(r.high * 100)], p_value: Math.round(r.pValue * 1000) / 1000, significant: r.significant, enough_data: r.enough, link: "/revenue/experiments" })),
    whatsapp_last_30_days: waSum ? { conversations: waSum.conversations, median_reply_minutes: waSum.medianResponseMins, waiting_over_1h: waSum.waitingOverHour, asked_prices: waSum.pricing, asked_visit: waSum.visitRequests, led_to_meeting_pct: waSum.toMeeting == null ? null : r1(waSum.toMeeting * 100), meeting_rate_fast_reply_pct: waSum.meetingRateAnsweredFast ? r1(waSum.meetingRateAnsweredFast.rate * 100) : null, meeting_rate_slow_reply_pct: waSum.meetingRateAnsweredSlow ? r1(waSum.meetingRateAnsweredSlow.rate * 100) : null, agents: waSum.agents.slice(0, 8), link: "/customers/whatsapp" } : null,
    prediction_models: models.map((m) => ({ outcome: m.target, in_use: m.status === "active", auc: r1((m.metrics as { auc?: number }).auc), why: m.decision, link: "/revenue/models" })),
    next_best_action_counts: actionCounts, link_next_actions: "/customers/next-actions",
    most_likely_to_buy: likely.map((p) => ({ customer: p.id, link: `/customers/${p.id}`, stage: p.stage, projects: p.projectIds.map((x) => projects.get(x)).filter(Boolean), chance_to_buy_pct: r1((p.purchaseProb ?? 0) * 100), reasons: (factors.get(p.id) ?? []).slice(0, 3).map((f) => f.label), next_action: p.action })),
  };
}

export const COPILOT_RULES = `
The data may also contain "customers_and_revenue" (CRM outcomes, attribution, audiences, experiments, WhatsApp, prediction models, next best actions).
- Link every number you use to where it can be checked, as a markdown link with the "link" given next to it (e.g. [Revenue by campaign](/revenue?...)). Use only links present in the data.
- Say "attributed" for revenue / sales credited by a model, and "measured incremental" only for experiment results. Never present attributed results as caused by the ads.
- Customers are identified only by id and link; never ask for or guess names or contact details.
- When asked what to do next (or when it clearly helps), end with a fenced block \`\`\`todo containing a JSON array of at most 5 items { "title": short action, "detail": one sentence with the numbers behind it, "href": one of the links } — these can be added to the team's to-do list.`;
