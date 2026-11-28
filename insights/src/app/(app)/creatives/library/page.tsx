import Link from "next/link";
import { approveAssetAction, importAssetsAction, rejectAssetAction, saveAssetAction } from "@/app/actions/personalise";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { assetPerformance } from "@/modules/personalise/assets";
import { MESSAGE_LABEL, MESSAGE_STAGES } from "@/modules/personalise/rules";

export const metadata = { title: "Creative library" };

type SP = Record<string, string | undefined>;
const TONE: Record<string, string> = { approved: "bg-emerald-50 text-emerald-700", rejected: "bg-rose-50 text-rose-700", draft: "bg-slate-100 text-slate-600" };

/** Creatives tagged by funnel message, project and language; only approved ones are used by journeys and next actions. */
export default async function Library({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireModule("creatives");
  const edit = canEdit(v) && canFeature(v, "creatives.library");
  const where = { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}), ...(sp.stage ? { stage: sp.stage } : {}), ...(sp.status ? { status: sp.status } : {}) };
  const [assets, projects, counts] = await Promise.all([
    db.contentAsset.findMany({ where, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 120 }),
    db.project.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.contentAsset.groupBy({ by: ["stage", "status"], where: { clientId: v.clientId }, _count: true }),
  ]);
  const perf = await assetPerformance(v.clientId, assets.map((a) => a.creativeExternalId));
  const n = (stage: string, status?: string) => counts.filter((c) => c.stage === stage && (!status || c.status === status)).reduce((a, c) => a + c._count, 0);
  const link = (patch: SP) => { const u = new URLSearchParams(); for (const [k, x] of Object.entries({ ...sp, ...patch })) if (x) u.set(k, x); return `/creatives/library${u.size ? `?${u}` : ""}`; };

  return (
    <>
      <PageHeader title="Creative library" sub="Tag each creative with the funnel message it carries; approved ones are offered to journey steps and next best actions">
        {edit && <form action={importAssetsAction}><button className="btn-ghost">Import from running ads</button></form>}
        <Link className="btn-ghost" href="/creatives">← Creatives</Link>
      </PageHeader>
      <div className="mb-4 flex flex-wrap gap-1 text-sm">
        <Link href={link({ stage: undefined })} className={`pill border ${!sp.stage ? "border-accent text-accent" : "border-line"}`}>All</Link>
        {MESSAGE_STAGES.map((s) => <Link key={s} href={link({ stage: s })} className={`pill border ${sp.stage === s ? "border-accent text-accent" : "border-line"}`}>{MESSAGE_LABEL[s]} · {n(s, "approved")}/{n(s)}</Link>)}
        <span className="ms-auto flex gap-1">{["draft", "approved", "rejected"].map((s) => <Link key={s} href={link({ status: sp.status === s ? undefined : s })} className={`pill border ${sp.status === s ? "border-accent text-accent" : "border-line"}`}>{s}</Link>)}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {assets.map((a) => {
          const p = perf.get(a.creativeExternalId);
          return (
            <form key={a.id} action={saveAssetAction} className="card flex flex-col gap-2 text-sm">
              <input type="hidden" name="id" value={a.id} />
              <div className="flex gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {a.thumbnail ? <img src={a.thumbnail} alt="" className="h-16 w-16 shrink-0 rounded object-cover" /> : <div className="h-16 w-16 shrink-0 rounded bg-bg" />}
                <div className="min-w-0">
                  <div className="truncate font-medium" title={a.name}>{a.name}</div>
                  <div className="line-clamp-2 text-xs text-muted" dir="auto">{a.headline || a.body || "—"}</div>
                  <span className={`pill mt-1 ${TONE[a.status]}`}>{a.status}</span>
                </div>
              </div>
              <div className="text-xs text-muted">{p ? `Last 90 days: ${Math.round(p.spend).toLocaleString()} spend · ${p.leads} leads · ${p.qualified.toFixed(0)} qualified · ${p.meetings.toFixed(0)} meetings · ${p.sales.toFixed(1)} sales (last touch)` : "No delivery in the last 90 days"}</div>
              <div className="grid grid-cols-2 gap-2">
                <select className="input !py-1 text-xs" name="stage" defaultValue={a.stage} disabled={!edit}>{MESSAGE_STAGES.map((s) => <option key={s} value={s}>{MESSAGE_LABEL[s]}</option>)}</select>
                <select className="input !py-1 text-xs" name="projectId" defaultValue={a.projectId ?? ""} disabled={!edit}><option value="">Any project</option>{projects.map((pr) => <option key={pr.id} value={pr.id}>{pr.name}</option>)}</select>
                <select className="input !py-1 text-xs" name="language" defaultValue={a.language} disabled={!edit}><option value="">Language?</option><option value="ar">Arabic</option><option value="en">English</option></select>
                <input className="input !py-1 text-xs" name="unitType" defaultValue={a.unitType} placeholder="Unit type (e.g. 2-bed)" disabled={!edit} />
              </div>
              {edit && (
                <div className="flex gap-2">
                  <button className="btn !py-1 text-xs" formAction={approveAssetAction}>Approve</button>
                  <button className="btn-ghost !py-1 text-xs">Save tags</button>
                  <button className="btn-ghost !py-1 text-xs text-bad" formAction={rejectAssetAction}>Reject</button>
                </div>
              )}
            </form>
          );
        })}
        {!assets.length && <div className="card text-sm text-muted md:col-span-3">No creatives here yet{edit ? " — import them from your running ads; the message each carries is guessed from its copy and where it ran, so check and approve." : "."}</div>}
      </div>
    </>
  );
}
