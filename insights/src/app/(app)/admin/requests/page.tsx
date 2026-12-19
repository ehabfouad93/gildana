import Link from "next/link";
import { deleteJoinRequestAction, saveJoinRequestAction } from "@/app/actions/join";
import { AdminBadge, AdminNav } from "@/components/admin-nav";
import { StatCard } from "@/components/bits";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { adSpendLabel, isJoinStatus, JOIN_SOURCE_LABEL, JOIN_STATUSES, type JoinStatus } from "@/lib/join-request";
import { PLATFORM_META } from "@/lib/platforms";
import { requireAdmin } from "@/lib/tenancy";
import type { Platform } from "@prisma/client";
import { ConvertForm } from "./convert-form";

export const metadata = { title: "Join requests" };
export const dynamic = "force-dynamic";

const PILL: Record<JoinStatus, string> = {
  new: "bg-amber-100 text-amber-800", contacted: "bg-blue-100 text-blue-800", converted: "bg-green-100 text-good", declined: "bg-slate-100 text-muted",
};
const day = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/**
 * Everyone who filled in "Request to join" on the landing page (/) or on the
 * shared link (/request). Work each one New → Contacted, then open a workspace
 * from it (Converted) or decline it.
 */
export default async function JoinRequests({ searchParams }: { searchParams: Promise<{ id?: string; status?: string }> }) {
  await requireAdmin();
  const { id, status } = await searchParams;
  const filter = status && isJoinStatus(status) ? status : null;
  const [rows, counts, open] = await Promise.all([
    db.joinRequest.findMany({ where: filter ? { status: filter } : {}, orderBy: { createdAt: "desc" }, take: 300 }),
    db.joinRequest.groupBy({ by: ["status"], _count: true }),
    id ? db.joinRequest.findUnique({ where: { id } }) : null,
  ]);
  const count = new Map(counts.map((c) => [c.status, c._count]));
  const total = counts.reduce((n, c) => n + c._count, 0);
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const prevStart = new Date(monthStart); prevStart.setMonth(prevStart.getMonth() - 1);
  const [thisMonth, lastMonth, sources] = await Promise.all([
    db.joinRequest.count({ where: { createdAt: { gte: monthStart } } }),
    db.joinRequest.count({ where: { createdAt: { gte: prevStart, lt: monthStart } } }),
    db.joinRequest.groupBy({ by: ["source"], _count: true }),
  ]);
  const top = [...sources].sort((a, b) => b._count - a._count)[0];
  const converted = count.get("converted") ?? 0;

  return (
    <>
      <PageHeader title="Join requests" badges={<AdminBadge />} sub="People who asked to join from the landing page, the /request link and the main Gildana site" share={false}>
        <a href="/request" target="_blank" className="btn-ghost">Open /request ↗</a>
        <a href="/" target="_blank" className="btn-ghost">Open landing page ↗</a>
      </PageHeader>

      <AdminNav active="/admin/requests" admin />
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="This month" value={thisMonth} sub={`${thisMonth - lastMonth >= 0 ? "+" : "−"}${Math.abs(thisMonth - lastMonth)} vs last month`} />
        <StatCard label="New" value={count.get("new") ?? 0} tone={(count.get("new") ?? 0) ? "warn" : "flat"} pill={(count.get("new") ?? 0) ? "answer" : undefined} sub="answer within a day" />
        <StatCard label="Became clients" value={converted} sub={total ? `${Math.round((converted / total) * 100)}% of all requests` : "—"} />
        <StatCard label="Top source" value={<span className="text-[18px]">{top ? (JOIN_SOURCE_LABEL[top.source] ?? top.source) || "Direct" : "—"}</span>} sub={top ? `${top._count} of ${total}` : "no requests yet"} />
      </div>
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Link href="/admin/requests" className={`pill !px-3 !py-1 ${!filter ? "bg-forest text-white" : "bg-panel border border-line"}`}>All ({total})</Link>
        {(Object.keys(JOIN_STATUSES) as JoinStatus[]).map((s) => (
          <Link key={s} href={`/admin/requests?status=${s}`} className={`pill !px-3 !py-1 ${filter === s ? "bg-forest text-white" : "bg-panel border border-line"}`}>{JOIN_STATUSES[s]} ({count.get(s) ?? 0})</Link>
        ))}
      </div>

      <div className={`grid gap-4 ${open ? "lg:grid-cols-[1fr_420px]" : ""}`}>
        <div className="card overflow-x-auto !p-0">
          <table className="tbl">
            <thead><tr><th>Received</th><th>Name</th><th>Business</th><th>Ad spend</th><th>Platforms</th><th>Source</th><th>Status</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={r.id === open?.id ? "bg-amber-50" : ""}>
                  <td className="text-xs text-muted">{day(r.createdAt)}</td>
                  <td><Link href={`/admin/requests?id=${r.id}${filter ? `&status=${filter}` : ""}`} className="font-medium text-accent hover:underline">{r.name}</Link><div className="text-xs text-muted">{r.email}</div></td>
                  <td>{r.company || "—"}<div className="text-xs text-muted">{r.kind === "agency" ? "Agency" : "Brand"}</div></td>
                  <td className="text-xs">{adSpendLabel(r.adSpend) || "—"}</td>
                  <td className="text-xs">{r.platforms.map((p) => PLATFORM_META[p as Platform]?.label ?? p).join(", ") || "—"}</td>
                  <td className="text-xs text-muted">{JOIN_SOURCE_LABEL[r.source] ?? r.source}{r.utmSource ? ` · ${r.utmSource}` : ""}</td>
                  <td><span className={`pill ${PILL[(isJoinStatus(r.status) ? r.status : "new") as JoinStatus]}`}>{JOIN_STATUSES[(isJoinStatus(r.status) ? r.status : "new") as JoinStatus]}</span></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={7} className="py-8 text-center text-muted">No requests yet. Share <span className="font-mono">/request</span> to get the first one.</td></tr>}
            </tbody>
          </table>
        </div>

        {open && (
          <div className="space-y-4">
            <div className="card space-y-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div><h2 className="text-lg font-semibold">{open.name}</h2><div className="text-muted">{open.jobTitle || "—"}{open.company ? ` · ${open.company}` : ""}</div></div>
                <Link href={`/admin/requests${filter ? `?status=${filter}` : ""}`} className="text-muted hover:text-ink" aria-label="Close">✕</Link>
              </div>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-muted">Email</dt><dd><a href={`mailto:${open.email}`} className="text-accent hover:underline">{open.email}</a></dd>
                <dt className="text-muted">WhatsApp</dt><dd>{open.phone ? <a href={`https://wa.me/${open.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className="text-accent hover:underline">{open.phone}</a> : "—"}</dd>
                <dt className="text-muted">Website</dt><dd className="break-all">{open.website || "—"}</dd>
                <dt className="text-muted">Type</dt><dd>{open.kind === "agency" ? "Agency, several brands" : "One business"}</dd>
                <dt className="text-muted">Ad spend</dt><dd>{adSpendLabel(open.adSpend) || "—"}</dd>
                <dt className="text-muted">Platforms</dt><dd>{open.platforms.map((p) => PLATFORM_META[p as Platform]?.label ?? p).join(", ") || "—"}</dd>
                <dt className="text-muted">Came from</dt><dd className="break-all">{JOIN_SOURCE_LABEL[open.source] ?? open.source}{[open.utmSource, open.utmMedium, open.utmCampaign].filter(Boolean).length ? ` · ${[open.utmSource, open.utmMedium, open.utmCampaign].filter(Boolean).join(" / ")}` : ""}{open.referrer ? ` · ${open.referrer}` : ""}</dd>
                <dt className="text-muted">Received</dt><dd>{day(open.createdAt)}</dd>
              </dl>
              {open.about && <p className="whitespace-pre-wrap rounded-lg bg-bg p-3">{open.about}</p>}

              <form action={saveJoinRequestAction} className="space-y-2 border-t border-line pt-3">
                <input type="hidden" name="id" value={open.id} />
                <div><label className="label" htmlFor="r-status">Status</label>
                  <select className="input" id="r-status" name="status" defaultValue={open.status}>
                    {(Object.keys(JOIN_STATUSES) as JoinStatus[]).map((s) => <option key={s} value={s} disabled={s === "converted" && !open.clientId}>{JOIN_STATUSES[s]}</option>)}
                  </select></div>
                <div><label className="label" htmlFor="r-notes">Notes (only Gildana sees these)</label><textarea className="input min-h-20" id="r-notes" name="notes" defaultValue={open.notes} /></div>
                <button className="btn">Save</button>
              </form>
            </div>

            <div className="card text-sm">
              <h3 className="mb-2 font-semibold">Open a workspace</h3>
              {open.clientId
                ? <p>Opened. <Link href={`/admin/clients/${open.clientId}`} className="text-accent hover:underline">Go to the client →</Link></p>
                : <ConvertForm id={open.id} company={open.company || open.name} email={open.email} agency={open.kind === "agency"} />}
            </div>

            <form action={deleteJoinRequestAction} className="text-end">
              <input type="hidden" name="id" value={open.id} />
              <button className="text-xs text-bad hover:underline">Delete this request</button>
            </form>
          </div>
        )}
      </div>
    </>
  );
}
