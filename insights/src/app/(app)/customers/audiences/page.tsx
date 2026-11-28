import Link from "next/link";
import { activationConsentAction, newFromTemplateAction } from "@/app/actions/customer-audiences";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { describe, parseRule } from "@/modules/audiences/rules";
import { TEMPLATES } from "@/modules/audiences/templates";

export const metadata = { title: "Audiences" };

/** Dynamic audiences built from customer profiles, kept in sync with the ad platforms. */
export default async function Audiences() {
  const v = await requireModule("customers");
  const edit = canEdit(v) && canFeature(v, "customers.audiences");
  const scope = { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) };
  const [audiences, projects, client, moves] = await Promise.all([
    db.audience.findMany({ where: { ...scope, journeyId: null }, orderBy: { updatedAt: "desc" }, include: { destinations: { select: { platform: true, status: true, sentCount: true, matchedLow: true } } } }),
    db.project.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.client.findUniqueOrThrow({ where: { id: v.clientId }, select: { activationConsent: true } }),
    db.audienceMember.groupBy({ by: ["audienceId"], where: { audience: scope, enteredAt: { gte: new Date(Date.now() - 7 * 864e5) }, leftAt: null }, _count: true }),
  ]);
  const names = { projects: Object.fromEntries(projects.map((p) => [p.id, p.name])), audiences: Object.fromEntries(audiences.map((a) => [a.id, a.name])) };
  const entered = new Map(moves.map((m) => [m.audienceId, m._count]));
  const owner = v.role === "OWNER" || v.isGildana;

  return (
    <>
      <PageHeader title="Customers" sub="Audiences update themselves every 15 minutes and keep their ad-platform copies in sync">
        {edit && <Link className="btn" href="/customers/audiences/new">New audience</Link>}
      </PageHeader>
      <CustomersNav active="/customers/audiences" />

      <div className="card mb-4 overflow-x-auto">
        <table className="tbl">
          <thead><tr><th>Audience</th><th className="num">People</th><th className="num">New (7 d)</th><th>Synced to</th><th>Updated</th></tr></thead>
          <tbody>
            {audiences.map((a) => {
              let rule = "";
              try { rule = describe(parseRule(a.rule), names); } catch { rule = "Rule needs fixing"; }
              return (
                <tr key={a.id} className={a.status === "paused" ? "opacity-60" : ""}>
                  <td className="!whitespace-normal"><Link className="font-medium hover:underline" href={`/customers/audiences/${a.id}`}>{a.name}</Link>{a.status === "paused" && <span className="ms-2 text-xs text-muted">paused</span>}<div className="max-w-xl text-xs text-muted">{rule}</div></td>
                  <td className="num">{a.size.toLocaleString()}</td>
                  <td className="num">{(entered.get(a.id) ?? 0).toLocaleString()}</td>
                  <td className="text-xs">{a.destinations.map((d) => `${d.platform[0]}${d.platform.slice(1).toLowerCase()}${d.status === "error" ? " ⚠" : d.status === "paused" ? " (paused)" : ""}`).join(", ") || <span className="text-muted">—</span>}</td>
                  <td className="text-xs text-muted">{a.lastEvaluatedAt?.toISOString().slice(0, 16).replace("T", " ") ?? "—"}</td>
                </tr>
              );
            })}
            {!audiences.length && <tr><td colSpan={5} className="text-muted">No audiences yet — start from a template below or build your own.</td></tr>}
          </tbody>
        </table>
      </div>

      {edit && (
        <div className="card mb-4">
          <h2 className="mb-1 font-semibold">Start from a template</h2>
          <p className="mb-3 text-sm text-muted">Each one is a normal audience you can edit afterwards.</p>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {TEMPLATES.map((t) => (
              <form key={t.key} action={newFromTemplateAction} className="flex flex-col gap-2 rounded-lg border border-line p-3 text-sm">
                <input type="hidden" name="template" value={t.key} />
                <div className="font-medium">{t.name}{t.suppression && <span className="pill ms-2 bg-rose-50 text-rose-700">exclusion</span>}</div>
                <p className="flex-1 text-xs text-muted">{t.why}</p>
                {t.needsProject && (projects.length
                  ? <select className="input !py-1 text-xs" name="projectId" required>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
                  : <p className="text-xs text-bad">Add a project first on the <Link className="underline" href="/customers/projects">Projects</Link> tab.</p>)}
                <button className="btn-ghost justify-center" disabled={t.needsProject && !projects.length}>Create</button>
              </form>
            ))}
          </div>
        </div>
      )}

      <div className="card text-sm">
        <h2 className="mb-1 font-semibold">Who is sent to ad platforms</h2>
        <p className="mb-3 text-muted">Only phone numbers and emails are sent, SHA-256 hashed in each platform&apos;s format. Match counts are shown only when the platform reports them.</p>
        <form action={activationConsentAction} className="space-y-2">
          <label className="flex items-start gap-2"><input type="radio" name="mode" value="leads_ok" defaultChecked={client.activationConsent !== "strict"} disabled={!owner} />
            <span><b>Leads and CRM contacts, unless they said no</b> — people who gave their details in an ad lead form, to your sales team or through your CRM. Website-only visitors need recorded ads consent.</span></label>
          <label className="flex items-start gap-2"><input type="radio" name="mode" value="strict" defaultChecked={client.activationConsent === "strict"} disabled={!owner} />
            <span><b>Only people with recorded ads consent</b> — from your consent banner (<code>gildana(&quot;consent&quot;, …)</code>), CRM or API.</span></label>
          {owner && canFeature(v, "customers.activate") && <button className="btn-ghost">Save</button>}
        </form>
      </div>
    </>
  );
}
