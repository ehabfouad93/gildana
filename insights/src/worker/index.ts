/**
 * Background worker: run with `npm run worker` next to the web process.
 *
 * SyncRun doubles as the queue — jobs are claimed with FOR UPDATE SKIP LOCKED,
 * so several workers can run side by side without taking the same job.
 */
import { db } from "@/lib/db";
import { lastNDays, ymd } from "@/lib/dates";
import { refreshFxRates } from "@/lib/fx";
import { deliverLeads } from "@/lib/lead-sync";
import { resolveLeads } from "@/modules/customers/service";
import { backfillVisitorKeys } from "@/modules/identity/service";
import { evaluateDue } from "@/modules/audiences/evaluate";
import { syncDue } from "@/modules/activation/sync";
import { sendConversions } from "@/modules/conversions/send";
import { predictDue } from "@/modules/predict/run";
import { trackAllJourneys } from "@/modules/journeys/journeys";
import { startQueueWorkers } from "@/lib/queue";
import { counter, startTelemetry } from "@/lib/telemetry";
import { applyRetention } from "@/lib/governance";
import { auditDue, backfillStages, runAudit, runRules } from "@/lib/optimise-run";
import { RateLimitError } from "@/platforms/types";
import { enqueueInitialSync, enqueueLive, enqueueSync, liveMinutes } from "@/lib/jobs";
import { runGeoAudit, runVisibility } from "./geo";
import { runCrawl } from "./seo";
import { syncAccount } from "./sync";
import { claudeEnabled } from "@/lib/claude";
import { loadSettings } from "@/lib/settings";

const POLL_MS = 3_000;
const SCHEDULE_EVERY_MS = 60_000;
/** Full 28-day re-sync (late conversions, attribution changes); the live refresh covers today in between. */
const FULL_RESYNC_MS = 6 * 60 * 60_000;
const MAX_ATTEMPTS = 5;

type Claimed = { id: string; accountId: string; kind: string; fromDate: Date; toDate: Date; attempts: number };

async function claim(): Promise<Claimed | null> {
  const rows = await db.$queryRaw<Claimed[]>`
    UPDATE "SyncRun" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1
    WHERE id = (
      SELECT id FROM "SyncRun"
      WHERE status = 'QUEUED' AND "runAfter" <= now()
        AND NOT EXISTS (SELECT 1 FROM "SyncRun" r WHERE r."accountId" = "SyncRun"."accountId" AND r.status = 'RUNNING')
        -- two slots claiming at the same instant can't both pick the same account
        AND pg_try_advisory_xact_lock(hashtext("SyncRun"."accountId"))
      ORDER BY priority DESC, "createdAt" ASC, "toDate" DESC
      FOR UPDATE SKIP LOCKED LIMIT 1
    )
    RETURNING id, "accountId", kind, "fromDate", "toDate", attempts`;
  return rows[0] ?? null;
}

async function runOne(job: Claimed) {
  const lines: string[] = [];
  const from = ymd(job.fromDate), to = ymd(job.toDate);
  try {
    await syncAccount(job.accountId, from, to, (s) => lines.push(s), job.kind);
    await db.syncRun.update({ where: { id: job.id }, data: { status: "DONE", finishedAt: new Date(), log: lines.join("\n"), error: "" } });
    counter("syncs", { result: "ok", kind: job.kind });
    console.log(`[sync] ${job.accountId} ${from}..${to} ok — ${lines.join("; ")}`);
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    counter("syncs", { result: e instanceof RateLimitError ? "throttled" : "error", kind: job.kind });
    if (e instanceof RateLimitError) return pauseThrottled(job, e, lines);
    const retry = job.attempts < MAX_ATTEMPTS;
    await db.syncRun.update({
      where: { id: job.id },
      data: {
        status: retry ? "QUEUED" : "FAILED", error: msg.slice(0, 2000), log: lines.join("\n"), finishedAt: new Date(),
        runAfter: new Date(Date.now() + 60_000 * 2 ** job.attempts),
      },
    });
    await db.adAccount.update({ where: { id: job.accountId }, data: { syncError: msg.slice(0, 500) } }).catch(() => {});
    console.error(`[sync] ${job.accountId} ${from}..${to} failed (attempt ${job.attempts}): ${msg}`);
  }
}

/**
 * The platform throttled this account: put this part back (without using up a
 * retry) and hold every waiting part of the account until Meta's own estimate
 * of when calls are allowed again, so nothing keeps knocking in the meantime.
 */
async function pauseThrottled(job: Claimed, e: RateLimitError, lines: string[]) {
  const until = new Date(Date.now() + e.waitMs);
  const note = `Meta is rate-limiting this ad account (too many calls) — resuming at ${until.toISOString().slice(11, 16)} UTC. Data already synced stays visible.`;
  await db.syncRun.update({
    where: { id: job.id },
    data: { status: "QUEUED", attempts: Math.max(0, job.attempts - 1), runAfter: until, error: note, log: lines.join("\n") },
  });
  await db.syncRun.updateMany({ where: { accountId: job.accountId, status: "QUEUED", runAfter: { lt: until } }, data: { runAfter: until } });
  await db.adAccount.update({ where: { id: job.accountId }, data: { syncError: note } }).catch(() => {});
  console.warn(`[sync] ${job.accountId} throttled by the platform — waiting ${Math.round(e.waitMs / 60_000)} min`);
}

/**
 * Website jobs (SEO crawls, GEO audits, AI-visibility checks) share the loop.
 * Each is claimed by flipping its status in one UPDATE, so two workers never
 * run the same one.
 */
async function websiteJob(): Promise<boolean> {
  const crawl = await db.$queryRaw<{ id: string }[]>`UPDATE "SeoCrawl" SET status = 'running' WHERE id = (SELECT id FROM "SeoCrawl" WHERE status = 'queued' ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id`;
  if (crawl[0]) {
    await runCrawl(crawl[0].id).catch((e) => db.seoCrawl.update({ where: { id: crawl[0].id }, data: { status: "failed", error: String(e.message ?? e).slice(0, 1000), finishedAt: new Date() } }));
    return true;
  }
  const audit = await db.$queryRaw<{ id: string }[]>`UPDATE "GeoAudit" SET status = 'running' WHERE id = (SELECT id FROM "GeoAudit" WHERE status = 'queued' ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id`;
  if (audit[0]) {
    await runGeoAudit(audit[0].id).catch((e) => db.geoAudit.update({ where: { id: audit[0].id }, data: { status: "failed", error: String(e.message ?? e).slice(0, 1000), finishedAt: new Date() } }));
    return true;
  }
  return false;
}

/**
 * Weekly SEO crawls: each site that has been crawled before (and has weekly
 * crawls on) gets a new crawl 7 days after the last, plus its competitors.
 */
async function scheduleCrawls() {
  const week = new Date(Date.now() - 7 * 86_400_000);
  const sites = await db.site.findMany({ where: { autoCrawl: true, crawls: { some: { competitor: "", status: "done" } } }, select: { id: true, competitors: true } });
  for (const s of sites) {
    const last = await db.seoCrawl.findFirst({ where: { siteId: s.id, competitor: "" }, orderBy: { createdAt: "desc" } });
    if (!last || last.createdAt > week || last.status === "queued" || last.status === "running") continue;
    await db.seoCrawl.create({ data: { siteId: s.id, maxPages: last.maxPages } });
    for (const comp of s.competitors) await db.seoCrawl.create({ data: { siteId: s.id, competitor: comp, maxPages: 40 } });
  }
}

/** Re-checks every tracked AI question once a week. */
async function scheduleVisibility() {
  const { enabledEngines } = await import("@/lib/ai-engines");
  if (!enabledEngines().length) return;
  const due = await db.aiPrompt.findMany({ where: { results: { none: { checkedAt: { gt: new Date(Date.now() - 7 * 86_400_000) } } } }, take: 20 });
  for (const p of due) await runVisibility(p.id).catch((e) => console.error("[visibility]", e.message));
}

/** Queues refreshes for accounts that are due, and backfills for new ones. */
async function schedule() {
  // Jobs orphaned by a crashed worker go back in the queue.
  await db.syncRun.updateMany({ where: { status: "RUNNING", startedAt: { lt: new Date(Date.now() - 30 * 60_000) } }, data: { status: "QUEUED" } });

  const accounts = await db.adAccount.findMany({
    // Every connected account syncs, assigned to a company or not; Gildana's agency pools only serve shared accounts.
    where: { enabled: true, connection: { status: "active", isAgency: false } },
    select: { id: true, lastSyncAt: true, lastFullSyncAt: true, syncRuns: { where: { status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true }, take: 1 } },
  });
  const window = lastNDays(28);
  const liveMs = liveMinutes() * 60_000;
  // An account whose sync just gave up after every retry rests for an hour instead of being re-queued at once.
  const resting = new Set((await db.syncRun.findMany({ where: { status: "FAILED", finishedAt: { gt: new Date(Date.now() - 60 * 60_000) } }, select: { accountId: true }, distinct: ["accountId"] })).map((r) => r.accountId));
  for (const a of accounts) {
    if (a.syncRuns.length || resting.has(a.id)) continue;
    if (!a.lastSyncAt) await enqueueInitialSync(a.id);
    else if (!a.lastFullSyncAt || Date.now() - a.lastFullSyncAt.getTime() > FULL_RESYNC_MS) await enqueueSync(a.id, window.from, ymd(new Date()));
    else if (Date.now() - a.lastSyncAt.getTime() > liveMs) await enqueueLive(a.id);
  }

  // Tokens past their expiry stop syncing until someone reconnects.
  await db.adConnection.updateMany({ where: { isDemo: false, status: "active", refreshEnc: null, expiresAt: { lt: new Date() } }, data: { status: "expired", lastError: "Access token expired — reconnect this login." } });
}

/** Once a day per workspace: the audit and the automation rules add their suggestions to the to-do list. They never change an account. */
/** Once a day: data older than each workspace's retention is deleted. */
let lastRetention = 0;
async function retention() {
  if (Date.now() - lastRetention < 24 * 60 * 60_000) return;
  lastRetention = Date.now();
  const r = await applyRetention();
  if (r.sessions || r.messages) console.log(`[retention] removed ${r.sessions} old website sessions and ${r.messages} old messages`);
}

async function dailyOptimise() {
  const filled = await backfillStages();
  if (filled) console.log(`[audit] funnel stage set for ${filled} ad sets`);
  for (const clientId of await auditDue()) {
    const a = await runAudit(clientId);
    const r = await runRules(clientId);
    if (a || r) console.log(`[audit] ${clientId}: ${a} audit and ${r} rule suggestions`);
  }
}

/** Parallel job slots; each account's jobs still run one at a time. */
const SLOTS = Math.max(1, Math.min(10, Number(process.env.WORKER_CONCURRENCY) || 5));

async function main() {
  await startTelemetry("insights-worker");
  console.log(`[worker] started with ${SLOTS} parallel jobs`);
  startQueueWorkers();
  let lastSchedule = 0;
  let stop = false;
  process.on("SIGTERM", () => (stop = true));
  process.on("SIGINT", () => (stop = true));

  const slot = async (n: number) => {
    while (!stop) {
      await loadSettings();
      if (n === 0 && Date.now() - lastSchedule > SCHEDULE_EVERY_MS) {
        lastSchedule = Date.now();
        await schedule().catch((e) => console.error("[schedule]", e));
        await scheduleVisibility().catch((e) => console.error("[visibility]", e));
        await scheduleCrawls().catch((e) => console.error("[seo] weekly crawls", e.message));
        await dailyOptimise().catch((e) => console.error("[audit]", e.message));
        await retention().catch((e) => console.error("[retention]", e.message));
        await resolveLeads({ budgetMs: 20_000 }).then((n) => n && console.log(`[customers] ${n} leads resolved into customer profiles`)).catch((e) => console.error("[customers]", e.message));
        await backfillVisitorKeys().catch((e) => console.error("[customers] visitor keys", e.message));
        await evaluateDue(15, 20_000).then((n) => n && console.log(`[audiences] ${n} evaluated`)).catch((e) => console.error("[audiences]", e.message));
        await trackAllJourneys().catch((e) => console.error("[journeys]", e.message));
        await syncDue(20_000).then((n) => n && console.log(`[activation] ${n} destinations synced`)).catch((e) => console.error("[activation]", e.message));
        await predictDue(30_000).then((n) => n && console.log(`[predict] ${n} workspaces retrained`)).catch((e) => console.error("[predict]", e.message));
        await sendConversions(15_000).then((n) => n && console.log(`[conversions] sent ${n}`)).catch((e) => console.error("[conversions]", e.message));
        await deliverLeads().then((r) => (r.sent || r.failed) && console.log(`[leads] sent ${r.sent}, failed ${r.failed}`)).catch((e) => console.error("[leads]", e.message));
        await refreshFxRates().then((n) => n && console.log(`[fx] stored ${n} exchange rates`)).catch((e) => console.error("[fx]", e.message));
      }
      const job = await claim().catch((e) => (console.error("[claim]", e), null));
      if (job) await runOne(job);
      else if (n !== 0 || !(await websiteJob().catch((e) => (console.error("[website]", e), false)))) await new Promise((r) => setTimeout(r, POLL_MS));
    }
  };
  await Promise.all(Array.from({ length: SLOTS }, (_, n) => slot(n)));
  await db.$disconnect();
}

if (process.argv.includes("--once")) {
  // Drain the queue and exit — used by tests and the seed script.
  (async () => {
    await loadSettings(true);
    await schedule();
    for (let j = await claim(); j; j = await claim()) await runOne(j);
    while (await websiteJob()) { /* drain */ }
    await db.$disconnect();
  })();
} else {
  main();
}
