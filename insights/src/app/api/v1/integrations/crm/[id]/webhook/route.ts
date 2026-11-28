import { db } from "@/lib/db";
import { apiError, ok } from "@/modules/api/http";
import { authorised, ingestCrm, secretOf } from "@/modules/crm/ingest";
import { records } from "@/modules/crm/mapping";
import { enqueueAudiences, enqueueCrm, redisUrl } from "@/lib/queue";

/**
 * Inbound CRM webhook (Revenect or any CRM): one record or a list of up to 500.
 * Authenticate with X-Gildana-Signature: sha256=<HMAC of the body>, with
 * Authorization: Bearer <secret>, or with ?token=<secret>.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = await db.crmConnection.findUnique({ where: { id } });
  if (!c || !c.active) return apiError(404, "not_found", "No active CRM connection with this id.");
  const raw = await req.text();
  if (raw.length > 5_000_000) return apiError(413, "too_large", "Send at most 5 MB per request.");
  const ok_ = authorised(secretOf(c), raw, {
    signature: req.headers.get("x-gildana-signature"),
    bearer: (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "") || null,
    token: new URL(req.url).searchParams.get("token"),
  });
  if (!ok_) return apiError(401, "bad_signature", "Signature or secret doesn't match this connection.");
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return apiError(400, "invalid_json", "The body is not valid JSON."); }
  // Big batches (history exports) are processed in the background with retries when Redis is on.
  if (redisUrl() && records(body).length > 50) {
    await enqueueCrm(c.id, body);
    return ok({ queued: Math.min(500, records(body).length) }, 202);
  }
  const r = await ingestCrm(c.id, body);
  await enqueueAudiences(c.clientId); // suppression lists catch up within a minute
  return ok(r);
}
