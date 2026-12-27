import Link from "next/link";
import { redirect } from "next/navigation";
import { deleteDestinationAction, toggleDestinationAction } from "@/app/actions/leads-sync";
import { AddDestination, TestDestination } from "@/components/leads-sync-forms";
import { PageHeader } from "@/components/shell";
import { decrypt } from "@/lib/crypto";
import { db } from "@/lib/db";
import { canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";

export const metadata = { title: "Leads sync" };

const SCRIPT = `function doPost(e) {
  var lead = JSON.parse(e.postData.contents);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var f = lead.fields || {};
  sheet.appendRow([lead.received_at, lead.company, lead.platform, lead.campaign, lead.ad_set, lead.ad, lead.form,
    f.full_name || f.name || "", f.phone_number || f.phone || "", f.email || "", JSON.stringify(f)]);
  return ContentService.createTextOutput("ok");
}`;

/** Send every new lead, as it arrives, to a CRM, an automation tool or a Google Sheet. */
export default async function LeadsSync() {
  const v = await requireModule("companies");
  if (!canFeature(v, "companies.leads_sync")) redirect("/companies");
  const edit = canEdit(v);
  const [companies, dests] = await Promise.all([
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.leadDestination.findMany({ where: { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) }, orderBy: { createdAt: "asc" } }),
  ]);
  const counts = await db.leadDelivery.groupBy({ by: ["destinationId", "status"], where: { destinationId: { in: dests.map((d) => d.id) } }, _count: true });
  const n = (id: string, status: string) => counts.find((c) => c.destinationId === id && c.status === status)?._count ?? 0;
  const host = (enc: string) => { try { const u = new URL(decrypt(enc)); return `${u.hostname}${u.pathname.length > 1 ? "/…" : ""}`; } catch { return "—"; } };

  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const sentMonth = dests.length ? await db.leadDelivery.count({ where: { destinationId: { in: dests.map((d) => d.id) }, status: "sent", sentAt: { gte: monthStart } } }) : 0;
  const month = monthStart.toLocaleDateString("en-GB", { month: "long" });

  return (
    <>
      <PageHeader title="Leads sync" sub="Every new lead from your ad forms, sent to your CRM or sheet within about a minute" share={false}
        badges={dests.length ? <span className="pill bg-[#E3F7EC] text-[#0E8A50]">{sentMonth.toLocaleString("en-US")} leads sent in {month}</span> : undefined}>
        <Link className="btn-ghost" href="/companies">← Companies</Link>
      </PageHeader>
      <section className="card mb-4 overflow-x-auto">
        <h2 className="mb-2 font-semibold">Destinations</h2>
        <table className="tbl">
          <thead><tr><th>Destination</th><th>Leads of</th><th>Sends to</th><th className="num">Sent</th><th>Status</th><th /></tr></thead>
          <tbody>
            {dests.map((d) => {
              const failed = n(d.id, "failed");
              const state = !d.enabled ? "paused" : d.lastError ? "retry" : "ok";
              return (
                <tr key={d.id}>
                  <td><span className="flex items-center gap-2 font-semibold"><i className="h-[9px] w-[9px] shrink-0 rounded-[3px]" style={{ background: state === "paused" ? "#B8C4BD" : state === "retry" ? "#F3B547" : "#12B76A" }} />{d.name}</span></td>
                  <td>{d.companyId ? companies.find((c) => c.id === d.companyId)?.name ?? "—" : "All companies"}</td>
                  <td className="font-mono text-[13px] text-muted">{host(d.urlEnc)}</td>
                  <td className="num font-semibold">{n(d.id, "sent").toLocaleString("en-US")}</td>
                  <td className="!whitespace-normal">
                    {state === "paused" ? <span className="pill bg-[#EEF1EE] text-[#55625B]">Paused</span>
                      : state === "retry" ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]" title={d.lastError ?? ""}>Retrying{failed ? ` · ${failed} waiting` : ""}</span>
                      : <span className="pill bg-[#E3F7EC] text-[#0E8A50]">{d.lastSentAt ? "Working" : "Waiting for the first lead"}</span>}
                    {state === "retry" && <div className="mt-0.5 max-w-[22rem] truncate text-xs text-bad">{d.lastError}</div>}
                    {state === "ok" && d.lastSentAt && <div className="mt-0.5 text-xs text-muted">last sent {d.lastSentAt.toISOString().slice(0, 16).replace("T", " ")} UTC</div>}
                  </td>
                  <td>
                    {edit && (
                      <div className="flex flex-wrap justify-end gap-3 text-sm">
                        <TestDestination id={d.id} />
                        <form action={toggleDestinationAction}><input type="hidden" name="id" value={d.id} /><button className="hover:underline">{d.enabled ? "Pause" : "Resume"}</button></form>
                        <form action={deleteDestinationAction}><input type="hidden" name="id" value={d.id} /><button className="text-bad hover:underline">Delete</button></form>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {!dests.length && <tr><td colSpan={6} className="py-6 text-center text-muted">No destination yet. Leads stay in the dashboard only.</td></tr>}
          </tbody>
        </table>
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="card text-sm">
          <h2 className="mb-3 font-semibold">Add a destination</h2>
          {edit ? <AddDestination companies={companies} mustPick={!!v.access} /> : <p className="text-muted">Read-only users can see destinations but not add them.</p>}
          <p className="mt-4 text-muted">One request per lead (JSON, POST), only for leads that arrive after the destination is added. If it is down we retry after 2, 10, 30 and 120 minutes.</p>
          <div className="mt-3 flex flex-wrap gap-2">{["Zapier", "Make", "HubSpot", "Zoho", "Odoo", "Any webhook"].map((x) => <span key={x} className="chip">{x}</span>)}</div>
          <p className="mt-2 text-xs text-muted">Zapier: “Webhooks by Zapier → Catch Hook”. Make: “Custom webhook”.</p>
        </section>
        <section className="card text-sm">
          <h2 className="mb-3 font-semibold">What is sent</h2>
          <pre className="overflow-x-auto rounded-xl bg-forest p-4 text-[12.5px] leading-relaxed text-[#E8F5EC]">{`{
  "id": "…", "received_at": "2026-11-15T09:30:00.000Z",
  "platform": "META", "account": "…", "company": "…",
  "campaign": "…", "ad_set": "…", "ad": "…", "form": "…",
  "fields": { "full_name": "…", "phone_number": "…", "email": "…" }
}`}</pre>
          <h3 className="mb-2 mt-4 font-semibold">Into a Google Sheet</h3>
          <ol className="grid gap-2">
            {["Open the sheet → Extensions → Apps Script, and paste the script below.", "Deploy → New deployment → Web app → “Execute as: Me”, “Who has access: Anyone”.", "Copy the web app address (it ends with /exec) and add it as a destination."].map((x, i) => (
              <li key={i} className="flex items-start gap-2.5"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[#E3F7EC] text-xs font-bold text-[#0E8A50]">{i + 1}</span><span className="pt-0.5">{x}</span></li>
            ))}
          </ol>
          <details className="mt-3">
            <summary className="cursor-pointer font-medium text-accent">Show the script</summary>
            <pre className="mt-2 overflow-x-auto rounded-lg bg-bg p-3 text-xs">{SCRIPT}</pre>
          </details>
        </section>
      </div>
    </>
  );
}
