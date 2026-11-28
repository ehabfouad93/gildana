import { Queue, Worker, type JobsOptions } from "bullmq";
import IORedis from "ioredis";
import { counter } from "@/lib/telemetry";

/**
 * Redis + BullMQ queues for the high-volume and bursty work. Each enqueue
 * falls back to doing the work right away when REDIS_URL isn't set, so the app
 * behaves the same without Redis (local development, tests).
 *
 * - collect:   website beacons — /api/collect answers at once, the worker writes them
 * - customers: profile refresh after website actions (one per person per 30 s)
 * - crm:       large CRM webhook batches, retried on failure
 * - audiences: re-evaluation shortly after CRM changes (one per audience per minute)
 *
 * Ad-platform syncs keep their own Postgres queue (SyncRun). Worker-safe.
 */

export const redisUrl = () => process.env.REDIS_URL?.trim() || "";
export const QUEUES = ["collect", "customers", "crm", "audiences"] as const;
export type QueueName = (typeof QUEUES)[number];

let conn: IORedis | null = null;
const queues = new Map<QueueName, Queue>();
function connection() {
  conn ??= new IORedis(redisUrl(), { maxRetriesPerRequest: null, enableReadyCheck: false });
  return conn;
}
export function queue(name: QueueName): Queue {
  if (!queues.has(name)) queues.set(name, new Queue(name, { connection: connection(), defaultJobOptions: { removeOnComplete: 1000, removeOnFail: 5000, attempts: 4, backoff: { type: "exponential", delay: 5_000 } } }));
  return queues.get(name)!;
}

async function add(name: QueueName, data: unknown, opts: JobsOptions = {}) {
  await queue(name).add(name, data, opts);
  counter("queue_jobs_added", { queue: name });
}

// ───────── producers (with inline fallback) ─────────

export type Beacon = { site: { id: string; domain: string; companyId: string; clientId: string }; payload: unknown; meta: { ua: string; country: string; city: string } };

export async function enqueueBeacon(b: Beacon) {
  if (!redisUrl()) { const { ingest } = await import("@/lib/track"); return ingest(b.site, b.payload as never, b.meta); }
  await add("collect", b);
}

export async function enqueueRefresh(customerId: string) {
  if (!redisUrl()) { const { refreshCustomer } = await import("@/modules/customers/service"); return refreshCustomer(customerId); }
  // Same job id = one refresh per person however many actions arrive in the window.
  await add("customers", { customerId }, { jobId: `refresh-${customerId}`, delay: 30_000 }).catch(() => {});
}

export async function enqueueCrm(connectionId: string, body: unknown) {
  await add("crm", { connectionId, body });
}

export async function enqueueAudiences(clientId: string) {
  if (!redisUrl()) return; // the worker evaluates every 15 minutes anyway
  const { db } = await import("@/lib/db");
  const list = await db.audience.findMany({ where: { clientId, status: "active" }, select: { id: true } });
  for (const a of list) await add("audiences", { audienceId: a.id }, { jobId: `eval-${a.id}-${Math.floor(Date.now() / 60_000)}`, delay: 60_000 }).catch(() => {});
}

// ───────── consumers (the worker process) ─────────

export function startQueueWorkers(log: (s: string) => void = console.log): Worker[] {
  if (!redisUrl()) return [];
  const opts = (concurrency: number) => ({ connection: connection(), concurrency });
  const workers = [
    new Worker("collect", async (j) => { const { ingest } = await import("@/lib/track"); const b = j.data as Beacon; await ingest(b.site, b.payload as never, b.meta); counter("beacons_ingested"); }, opts(20)),
    new Worker("customers", async (j) => { const { refreshCustomer } = await import("@/modules/customers/service"); await refreshCustomer(j.data.customerId); }, opts(5)),
    new Worker("crm", async (j) => { const { ingestCrm } = await import("@/modules/crm/ingest"); const r = await ingestCrm(j.data.connectionId, j.data.body); counter("crm_records", {}, r.accepted); }, opts(2)),
    new Worker("audiences", async (j) => { const { evaluateAudience } = await import("@/modules/audiences/evaluate"); await evaluateAudience(j.data.audienceId); }, opts(2)),
  ];
  for (const w of workers) w.on("failed", (j, e) => { counter("queue_jobs_failed", { queue: w.name }); log(`[queue] ${w.name} job ${j?.id} failed: ${e.message}`); });
  log(`[queue] consuming ${workers.map((w) => w.name).join(", ")} from Redis`);
  return workers;
}

/** Waiting / active / failed per queue, for the health page. */
export async function queueStats(): Promise<{ queue: QueueName; waiting?: number; active?: number; delayed?: number; failed?: number; completed?: number }[] | null> {
  if (!redisUrl()) return null;
  return Promise.all(QUEUES.map(async (q) => ({ queue: q, ...((await queue(q).getJobCounts("waiting", "active", "delayed", "failed", "completed")) as Record<string, number>) })));
}
