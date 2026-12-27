import { mode } from "@/lib/events/store";
import { queueStats } from "@/lib/queue";
import { AdminBadge, AdminNav } from "@/components/admin-nav";
import { StatCard } from "@/components/bits";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { PLATFORM_META } from "@/lib/platforms";
import { requireAdmin } from "@/lib/tenancy";

export const metadata = { title: "Sync health" };

export default async function Health() {
  await requireAdmin();
  const [counts, failed, stale, expired, last] = await Promise.all([
    db.syncRun.groupBy({ by: ["status"], _count: true }),
    db.syncRun.findMany({ where: { status: "FAILED" }, orderBy: { finishedAt: "desc" }, take: 30, include: { account: { include: { connection: { include: { client: true } } } } } }),
    db.adAccount.findMany({ where: { enabled: true, companyId: { not: null }, OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: new Date(Date.now() - 12 * 3600_000) } }] }, include: { connection: { include: { client: true } } }, take: 50 }),
    db.adConnection.findMany({ where: { status: { not: "active" } }, include: { client: true } }),
    db.syncRun.findFirst({ where: { status: "DONE" }, orderBy: { finishedAt: "desc" } }),
  ]);
  const n = (s: string) => counts.find((c) => c.status === s)?._count ?? 0;
  const workerAge = last?.finishedAt ? Math.round((Date.now() - last.finishedAt.getTime()) / 60000) : null;

  const [eventMode, qs] = await Promise.all([mode().catch(() => "postgres" as const), queueStats().catch(() => null)]);
  const since = new Date(Date.now() - 24 * 3600_000);
  const [hourly, failed24] = await Promise.all([
    db.$queryRaw<{ h: number; status: string; n: number }[]>`
      SELECT FLOOR(EXTRACT(EPOCH FROM (${new Date()}::timestamptz - "finishedAt")) / 3600)::int AS h, status, COUNT(*)::int AS n
      FROM "SyncRun" WHERE "finishedAt" >= ${since} AND status IN ('DONE', 'FAILED') GROUP BY 1, 2`,
    db.syncRun.count({ where: { status: "FAILED", finishedAt: { gte: since } } }),
  ]);
  const bars = Array.from({ length: 24 }, (_, i) => {
    const h = 23 - i;
    return { done: hourly.find((x) => x.h === h && x.status === "DONE")?.n ?? 0, failed: hourly.find((x) => x.h === h && x.status === "FAILED")?.n ?? 0 };
  });
  const peak = Math.max(1, ...bars.map((b) => b.done + b.failed));
  const workerOk = workerAge != null && workerAge <= 60;
  return (
    <>
      <PageHeader title="Sync health" badges={<AdminBadge />} sub="Is everything syncing? Every client's platform logins and sync jobs." share={false} />
      <AdminNav active="/admin/health" admin />
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Worker" value={<span className={`flex items-center gap-2 ${workerOk ? "text-[#0E8A50]" : n("QUEUED") ? "text-bad" : "text-muted"}`}><i className={`h-3 w-3 rounded-full ${workerOk ? "bg-[#12B76A]" : n("QUEUED") ? "bg-[#F0705A]" : "bg-[#B8C4BD]"}`} />{workerOk ? "Running" : n("QUEUED") ? "Stalled?" : "Idle"}</span>} sub={workerAge == null ? "no job finished yet" : `last job ${workerAge} min ago`} />
        <StatCard label="Queue" value={n("QUEUED")} sub={`${n("RUNNING")} running now`} />
        <StatCard label="Jobs done" value={n("DONE").toLocaleString("en-US")} sub={`${bars.reduce((k, b) => k + b.done, 0)} in the last 24 h`} />
        <StatCard label="Failed · 24 h" value={failed24} tone={failed24 ? "bad" : "flat"} pill={failed24 ? "check" : undefined} sub={`${n("FAILED")} failed in total`} />
      </div>
      {workerAge != null && workerAge > 60 && n("QUEUED") > 0 && <div className="card mb-4 border-red-200 bg-red-50 text-sm text-bad">Jobs are queued but none finished in the last hour. Is the worker process running? (<code>npm run worker</code>)</div>}

      <section className="card mb-4">
        <div className="mb-3 flex items-center justify-between"><h2 className="font-semibold">Jobs finished per hour</h2><span className="flex gap-3 text-xs text-muted"><span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#12B76A]" />Finished</span><span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#F0705A]" />Failed</span></span></div>
        <div className="flex h-36 items-end gap-1 border-b border-line">
          {bars.map((b, i) => (
            <div key={i} className="flex h-full flex-1 flex-col justify-end" title={`${24 - i} h ago: ${b.done} finished, ${b.failed} failed`}>
              {b.failed > 0 && <div className="rounded-t-sm bg-[#F0705A]" style={{ height: `${(b.failed / peak) * 100}%` }} />}
              <div className={`bg-[#12B76A] ${b.failed ? "" : "rounded-t-sm"}`} style={{ height: `${Math.max(b.done ? 2 : 0, (b.done / peak) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted"><span>24 h ago</span><span>12 h ago</span><span>now</span></div>
      </section>

      <div className="mb-4 grid items-start gap-4 lg:grid-cols-3">
        <Section title="Logins needing attention" empty="All logins are active." head={["Login", "Client"]}>
          {expired.map((c) => <tr key={c.id}><td className="!whitespace-normal"><span className="flex items-center gap-2 font-semibold"><i className="h-2 w-2 rounded-full" style={{ background: PLATFORM_META[c.platform].color }} />{PLATFORM_META[c.platform].label} · {c.label}</span><span className="block text-xs text-bad">{c.status}{c.lastError ? `: ${c.lastError.slice(0, 80)}` : ""}</span></td><td className="text-[13px]">{c.client?.name ?? "Gildana (agency)"}</td></tr>)}
        </Section>
        <Section title="Not synced in 12 hours" empty="Every assigned account is fresh." head={["Account", "Last sync"]}>
          {stale.map((a) => <tr key={a.id}><td className="!whitespace-normal"><span className="flex items-center gap-2 font-semibold"><i className="h-2 w-2 rounded-full" style={{ background: PLATFORM_META[a.platform].color }} />{a.name}</span><span className="block text-xs text-muted">{a.connection.client?.name ?? "Gildana (agency)"} · {PLATFORM_META[a.platform].label}</span>{a.syncError && <span className="block text-xs text-bad">{a.syncError.slice(0, 80)}</span>}</td><td className="text-[13px]">{a.lastSyncAt?.toISOString().slice(0, 16).replace("T", " ") ?? "never"}</td></tr>)}
        </Section>
        <Section title="Failed jobs" empty="No failed jobs." head={["Job", "When"]}>
          {failed.map((j) => <tr key={j.id}><td className="!whitespace-normal"><span className="font-semibold">{PLATFORM_META[j.account.platform].label} · {j.account.connection.client?.name ?? "Gildana"}</span><span className="block text-xs text-muted">{j.account.name}</span><span className="block text-xs text-bad">{(j.error ?? "").slice(0, 90)}</span></td><td className="text-[13px]">{j.finishedAt?.toISOString().slice(11, 16) ?? "—"}</td></tr>)}
        </Section>
      </div>

      <section className="card text-sm">
        <h2 className="mb-2 font-semibold">Infrastructure</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <div><div className="text-xs text-muted">Website events</div><div className="font-medium">{eventMode === "clickhouse" ? "ClickHouse" : eventMode === "dual" ? "Postgres + ClickHouse (run npm run events:backfill)" : "Postgres"}</div></div>
          <div><div className="text-xs text-muted">Queues</div><div className="font-medium">{qs ? "Redis / BullMQ" : "In-process (no REDIS_URL)"}</div>
            {qs && <div className="text-xs text-muted">{qs.map((q) => `${q.queue}: ${q.waiting ?? 0} waiting, ${q.active ?? 0} active, ${q.failed ?? 0} failed`).join(" · ")}</div>}</div>
          <div><div className="text-xs text-muted">Telemetry</div><div className="font-medium">{process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? `OpenTelemetry → ${process.env.OTEL_EXPORTER_OTLP_ENDPOINT}` : "Off (no OTEL_EXPORTER_OTLP_ENDPOINT)"}</div></div>
        </div>
      </section>
    </>
  );
}

function Section({ title, empty, head, children }: { title: string; empty: string; head: [string, string]; children: React.ReactNode[] }) {
  return (
    <section className="card">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {children.length ? <table className="tbl"><thead><tr><th>{head[0]}</th><th>{head[1]}</th></tr></thead><tbody>{children}</tbody></table> : <p className="py-4 text-sm text-muted">{empty}</p>}
    </section>
  );
}
