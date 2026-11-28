import { apiContext, apiError, ok } from "@/modules/api/http";
import { getCustomer } from "@/modules/customers/query";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await apiContext(req, "read");
  if (ctx instanceof Response) return ctx;
  const c = await getCustomer(ctx, (await params).id);
  if (!c) return apiError(404, "not_found", "No such customer in this workspace.");
  return ok({
    customerId: c.id, stage: c.stage,
    identityConfidence: { score: c.scores.identity, why: c.why.identity ?? [] },
    purchaseIntent: { score: c.scores.intent, why: c.why.intent ?? [] },
    customerValue: { score: c.scores.value, why: c.why.value ?? [] },
    conversionProbability: c.next.probability != null
      ? { nextStep: c.next.step, probability: c.next.probability, typicalDays: c.next.days, evidence: c.next.evidence, nextBestAction: c.next.action }
      : { nextStep: c.next.step, probability: null, reason: c.next.reason ?? "Not calculated yet (runs nightly).", nextBestAction: c.next.action },
    models: c.models.map((m) => ({ outcome: m.target, probability: m.probability, factors: m.factors, modelId: m.modelId, scoredAt: m.scoredAt })),
    method: { scores: "rules-v1", models: "gradient-boosted trees per outcome (GET /ml/models)", prediction: "transitions-v1 (own history, 30-day window, ≥30 people per cell)" },
  });
}
