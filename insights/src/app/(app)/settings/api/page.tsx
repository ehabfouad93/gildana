import Link from "next/link";
import { redirect } from "next/navigation";
import { revokeApiKeyAction } from "@/app/actions/customers";
import { ApiKeyForm } from "@/components/api-key-form";
import { ConfirmButton } from "@/components/confirm-button";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canManageTeam, requireWorkspace } from "@/lib/tenancy";
import { SCOPES } from "@/modules/api/http";

export const metadata = { title: "API keys" };

/** Workspace API keys for /api/v1 (CRM, WhatsApp, website back-end, data warehouse). */
export default async function ApiKeys() {
  const v = await requireWorkspace();
  if (!canManageTeam(v)) redirect("/overview");
  const keys = await db.apiKey.findMany({ where: { clientId: v.clientId }, orderBy: { createdAt: "desc" } });
  const sample = `POST /api/v1/customers/identify
Authorization: Bearer sk_live_…
Content-Type: application/json

{
  "identifiers": [
    { "type": "crm_id", "value": "NH-20931" },
    { "type": "phone", "value": "+2010…418" }
  ],
  "source": "crm",
  "profile": { "name": "Omar K.", "city": "Cairo" }
}`;
  return (
    <>
      <PageHeader title="API keys" sub="Let your CRM, WhatsApp provider or website back-end send and read customer data" share={false} crumbs={[{ label: "Settings", href: "/settings" }, { label: "API keys" }]}>
        <Link className="btn-ghost" href="/settings">← Settings</Link>
        <a className="btn-ghost" href="/api/v1/docs" target="_blank" rel="noreferrer">API documentation</a>
      </PageHeader>
      <section className="card mb-4 overflow-x-auto">
        <h2 className="mb-2 font-semibold">Keys</h2>
        <table className="tbl">
          <thead><tr><th>Name</th><th>Key</th><th>Permissions</th><th>Last used</th><th>Created</th><th /></tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id} className={k.revokedAt ? "opacity-60" : ""}>
                <td><span className="flex items-center gap-2 font-semibold"><i className="h-2 w-2 rounded-full" style={{ background: k.revokedAt ? "#B8C4BD" : "#12B76A" }} />{k.name}</span></td>
                <td className="font-mono text-[13px]">{k.prefix}…</td>
                <td className="text-[13px]">{k.scopes.map((x) => SCOPES.find((y) => y.key === x)?.label ?? x).join(" · ")}</td>
                <td className="text-[13px] text-muted">{k.lastUsedAt?.toISOString().slice(0, 16).replace("T", " ") ?? "never"}</td>
                <td className="text-[13px] text-muted">{k.createdAt.toISOString().slice(0, 10)}</td>
                <td className="text-end">{k.revokedAt ? <span className="pill bg-[#EEF1EE] text-[#55625B]">revoked</span> : <form action={revokeApiKeyAction}><input type="hidden" name="id" value={k.id} /><ConfirmButton className="text-[13px] text-bad hover:underline" message={`Revoke ${k.name}? Anything using it stops working at once.`}>Revoke</ConfirmButton></form>}</td>
              </tr>
            ))}
            {!keys.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No keys yet.</td></tr>}
          </tbody>
        </table>
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="card"><h2 className="mb-3 font-semibold">Create a key</h2><ApiKeyForm scopes={SCOPES.map((x) => ({ key: x.key, label: x.label }))} /><p className="mt-3 text-xs text-muted">You see the key once. Keep it on your server, never in a website or app.</p></section>
        <section className="card"><h2 className="mb-3 font-semibold">Send a customer</h2><pre className="overflow-x-auto rounded-xl bg-forest p-4 text-[12.5px] leading-relaxed text-[#E8F5EC]">{sample}</pre></section>
      </div>
    </>
  );
}
