import Link from "next/link";
import { createJourneyAction } from "@/app/actions/customer-audiences";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";
import { JOURNEY_TEMPLATES, type Step } from "@/modules/journeys/journeys";

export const metadata = { title: "Journeys" };

/** Automated remarketing and retention sequences built on customer audiences. */
export default async function Journeys() {
  const v = await requireModule("customers");
  const edit = canEdit(v) && canFeature(v, "customers.audiences");
  const [journeys, projects, companies] = await Promise.all([
    db.journey.findMany({ where: { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) }, orderBy: { createdAt: "desc" }, include: { _count: { select: { enrollments: { where: { exitedAt: null } } } } } }),
    db.project.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  return (
    <>
      <PageHeader title="Customers" sub="Each person gets the message for where they are in the funnel, and leaves when they book or buy" />
      <CustomersNav active="/customers/journeys" />
      <div className="card mb-4 overflow-x-auto">
        <table className="tbl">
          <thead><tr><th>Journey</th><th>Steps</th><th className="num">People in it</th><th>Status</th></tr></thead>
          <tbody>
            {journeys.map((j) => (
              <tr key={j.id}>
                <td><Link className="font-medium hover:underline" href={`/customers/journeys/${j.id}`}>{j.name}</Link></td>
                <td className="!whitespace-normal text-xs text-muted">{(j.steps as unknown as Step[]).map((s) => s.name).join(" → ")}</td>
                <td className="num">{j._count.enrollments.toLocaleString()}</td>
                <td className="text-xs">{j.status === "active" ? <span className="text-good">● active</span> : j.status}</td>
              </tr>
            ))}
            {!journeys.length && <tr><td colSpan={4} className="text-muted">No journeys yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && (
        <div className="grid gap-3 md:grid-cols-3">
          {JOURNEY_TEMPLATES.map((t) => (
            <form key={t.key} action={createJourneyAction} className="card flex flex-col gap-2 text-sm">
              <input type="hidden" name="template" value={t.key} />
              <div className="font-medium">{t.name}</div>
              <p className="flex-1 text-xs text-muted">{t.why}</p>
              <p className="text-xs">{t.steps("x").map((s) => s.name).join(" → ")}</p>
              {t.needsProject && (projects.length
                ? <select className="input !py-1 text-xs" name="projectId">{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                : <p className="text-xs text-bad">Add a project on the <Link className="underline" href="/customers/projects">Projects</Link> tab first.</p>)}
              {(v.access || companies.length > 1) && <select className="input !py-1 text-xs" name="companyId">{!v.access && <option value="">All companies</option>}{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
              <button className="btn-ghost justify-center" disabled={t.needsProject && !projects.length}>Create (as a draft)</button>
            </form>
          ))}
        </div>
      )}
    </>
  );
}
