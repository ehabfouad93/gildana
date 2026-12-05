import { headers } from "next/headers";
import { loadDemoCrmAction, retrainAction, saveConversionAction, saveCrmMappingAction, toggleConversionAction } from "@/app/actions/customer-audiences";
import { isDemoClient } from "@/modules/crm/demo";
import { MIN_PEOPLE, NEXT, SIGNALS, type Cell } from "@/modules/predict/model";
import { when } from "@/components/customer-bits";
import { AddCrmForm } from "@/components/crm-forms";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { accessWhere, canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";
import { OUTCOMES } from "@/modules/conversions/send";
import { DEFAULT_FIELDS, FIELD_KEYS, LIFECYCLE, type Mapping } from "@/modules/crm/mapping";
import { EVENT_LABEL } from "@/modules/customers/profile";

export const metadata = { title: "CRM and conversions" };

const DEFAULT_EVENT: Record<string, Record<string, string>> = {
  META: { qualified: "Qualified", meeting_booked: "Schedule", meeting_attended: "MeetingAttended", reservation: "Reservation", purchase: "Purchase" },
  GOOGLE: { purchase: "purchase" }, TIKTOK: { qualified: "Qualified", meeting_booked: "Schedule", purchase: "CompletePayment" },
};

export default async function Crm() {
  const v = await requireModule("customers");
  const edit = canEdit(v) && canFeature(v, "customers.crm");
  const h = await headers();
  const origin = process.env.APP_URL?.replace(/\/$/, "") || `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const [demo, model] = await Promise.all([isDemoClient(v.clientId), db.predictionModel.findFirst({ where: { clientId: v.clientId }, orderBy: { trainedAt: "desc" } })]);
  const cells = ((model?.cells ?? []) as unknown as Cell[]).filter((c) => c.n > 0);
  const [conns, companies, accounts, settings] = await Promise.all([
    db.crmConnection.findMany({ where: { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) }, orderBy: { createdAt: "asc" }, include: { deliveries: { orderBy: { receivedAt: "desc" }, take: 8 } } }),
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.adAccount.findMany({ where: { connection: { clientId: v.clientId }, enabled: true, platform: { in: ["META", "GOOGLE", "TIKTOK"] }, ...accessWhere(v.access) }, orderBy: [{ platform: "asc" }, { name: "asc" }], select: { id: true, name: true, platform: true } }),
    db.conversionSetting.findMany({ where: { clientId: v.clientId }, include: { account: { select: { name: true } }, sends: { orderBy: { sentAt: "desc" }, take: 5 } } }),
  ]);

  return (
    <>
      <PageHeader title="Customers" sub="Your CRM sends stages, meetings, reservations, sales and WhatsApp messages in; outcomes go back to the ad platforms" />
      <CustomersNav active="/customers/crm" />

      <div className="mb-4 space-y-3">
        {conns.filter((c) => c.kind !== "csv").map((c) => {
          const m = (c.mapping as Mapping) ?? { fields: {}, stages: {} };
          return (
            <div key={c.id} className="card text-sm">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">{c.name} <span className="text-xs font-normal text-muted">· {c.kind === "revenect" ? "Revenect" : "webhook"} · {c.companyId ? companies.find((x) => x.id === c.companyId)?.name : "all companies"}</span></span>
                <span className={`text-xs ${c.lastError ? "text-bad" : c.active ? "text-good" : "text-muted"}`}>{!c.active ? "off" : c.lastError ? `⚠ ${c.lastError}` : c.lastEventAt ? `● ${c.received.toLocaleString()} events · last ${when(c.lastEventAt)}` : "waiting for the first event"}</span>
              </div>
              <div className="mb-2 break-all font-mono text-xs">POST {origin}/api/v1/integrations/crm/{c.id}/webhook</div>
              {c.kind === "revenect" && <p className="mb-2 text-xs text-muted">Revenect: set this URL as a webhook for lead / stage changes and WhatsApp messages. If Revenect only offers an API to read from, share its API documentation — the pull adapter will be added on top of this connection.</p>}
              <details className="text-xs">
                <summary className="cursor-pointer text-muted">Field and stage mapping (empty = defaults)</summary>
                <form action={saveCrmMappingAction} className="mt-2 space-y-2">
                  <input type="hidden" name="id" value={c.id} />
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {FIELD_KEYS.map((k) => (
                      <label key={k}><span className="mb-0.5 block text-muted">{k}</span><input className="input !py-1 text-xs" name={`f_${k}`} defaultValue={m.fields?.[k] ?? ""} placeholder={DEFAULT_FIELDS[k].slice(0, 2).join(" / ")} disabled={!edit} /></label>
                    ))}
                  </div>
                  <label className="block"><span className="mb-0.5 block text-muted">Your stage names → step, one per line (e.g. <code>Hot = qualified</code>). Steps: {LIFECYCLE.join(", ")}</span>
                    <textarea className="input font-mono text-xs" rows={4} name="stages" defaultValue={Object.entries(m.stages ?? {}).map(([a, b]) => `${a} = ${b}`).join("\n")} disabled={!edit} /></label>
                  {edit && <div className="flex gap-3"><button className="btn-ghost">Save mapping</button><label className="flex items-center gap-1"><input type="checkbox" name="active" value="off" defaultChecked={!c.active} /> switched off</label></div>}
                </form>
              </details>
              {c.deliveries.length > 0 && (
                <details className="mt-1 text-xs"><summary className="cursor-pointer text-muted">Recent events</summary>
                  <ul className="mt-1 space-y-0.5">{c.deliveries.map((d) => <li key={d.id}>{when(d.receivedAt)} · <span className={d.status === "error" || d.status === "ignored" ? "text-bad" : ""}>{d.status}</span> · {EVENT_LABEL[d.eventType] ?? d.eventType}{d.error && ` — ${d.error}`}{d.customerId && <> · <a className="hover:underline" href={`/customers/${d.customerId}`}>profile</a></>}</li>)}</ul>
                </details>
              )}
            </div>
          );
        })}
        {edit && <div className="card"><h2 className="mb-3 font-semibold">Connect a CRM</h2><AddCrmForm companies={companies} origin={origin} mustPick={!!v.access} /></div>}
        {edit && demo && !conns.some((c) => c.name === "Revenect (demo)") && (
          <form action={loadDemoCrmAction} className="card flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>Demo workspace: load months of CRM history (qualified, meetings, reservations, sales, lost) for the demo leads, as if Revenect had been connected. Takes about half a minute.</span>
            <button className="btn-ghost">Load demo CRM history</button>
          </form>
        )}
        <div className="card text-sm text-muted">
          <h2 className="mb-1 font-semibold text-ink">What a CRM can send</h2>
          <pre className="overflow-x-auto rounded-lg bg-bg p-3 text-xs">{`{ "lead_id": "RV-1001", "phone": "+201001234567", "name": "…", "stage": "Meeting Scheduled",
  "project": "Porto Sokhna", "agent": "Omar", "updated_at": "2026-11-28T10:00:00Z" }

{ "contact_id": "RV-1001", "from": "+201001234567", "message": "بكام الشقة؟", "direction": "inbound" }`}</pre>
          <p className="mt-2">One record or a list (<code>[…]</code> or <code>{"{ \"data\": […] }"}</code>). Stage names in English or Arabic are understood (new, qualified, meeting, visited, no show, reservation / حجز, sold / تعاقد, lost…). WhatsApp messages asking about prices or a visit count as buying signals. The same record sent twice is stored once.</p>
        </div>
      </div>

      <div className="card mb-4 overflow-x-auto text-sm">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Next-step predictions — what they are based on</h2>
          {edit && <form action={retrainAction}><button className="btn-ghost">Recalculate now</button></form>}
        </div>
        <p className="mb-2 text-xs text-muted">Learned from your own history{model ? ` (${model.people.toLocaleString()} people, ${model.trainedAt.toISOString().slice(0, 16).replace("T", " ")} UTC, recalculated nightly)` : ""}: of everyone who reached a stage at least 30 days ago, how many moved on within 30 days — overall and when they showed a signal in the 14 days before. Cells under {MIN_PEOPLE} people aren&apos;t used.</p>
        {cells.length ? (
          <table className="tbl text-xs">
            <thead><tr><th>From</th><th>To</th><th>Signal</th><th className="num">People</th><th className="num">Moved on</th><th className="num">Rate</th><th className="num">Typical days</th></tr></thead>
            <tbody>{cells.map((c) => (
              <tr key={`${c.stage}-${c.signal}`} className={c.n < MIN_PEOPLE ? "text-muted" : ""}>
                <td>{EVENT_LABEL[c.stage] ?? c.stage}</td><td>{EVENT_LABEL[NEXT[c.stage] ?? ""] ?? NEXT[c.stage]}</td><td>{SIGNALS.find((x) => x.key === c.signal)?.label}</td>
                <td className="num">{c.n}</td><td className="num">{c.k}</td><td className="num">{Math.round(c.rate * 100)}%</td><td className="num">{c.medianDays ?? "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <p className="text-xs text-muted">No outcomes yet — connect your CRM or import its history.</p>}
      </div>

      <div className="card mb-4 text-sm">
        <h2 className="mb-1 font-semibold">Send outcomes back to the ad platforms</h2>
        <p className="mb-3 text-xs text-muted">Qualified leads, meetings, reservations and sales are sent as conversions (Meta Conversions API, Google enhanced conversions for leads, TikTok Events API) with hashed phone and email, so the platforms optimise for buyers instead of form fills. Only events from now on, only people of that account&apos;s company or with a lead from it, each once.</p>
        <div className="space-y-2">
          {settings.map((s) => (
            <div key={s.id} className="rounded-lg border border-line p-3 text-xs">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{s.platform} · {s.account.name} → {s.destination}</span>
                <span className={s.lastError ? "text-bad" : "text-muted"}>{s.enabled ? `${s.sent} sent${s.lastSentAt ? `, last ${when(s.lastSentAt)}` : ""}` : "off"}{s.lastError && ` · ⚠ ${s.lastError}`}</span>
              </div>
              <div className="text-muted">{Object.entries(s.events as Record<string, string>).map(([k, n]) => `${EVENT_LABEL[k] ?? k} → ${n}`).join(" · ")}</div>
              {edit && <form action={toggleConversionAction} className="mt-1"><input type="hidden" name="id" value={s.id} /><button className="hover:underline">{s.enabled ? "Switch off" : "Switch on"}</button></form>}
            </div>
          ))}
        </div>
        {edit && accounts.length > 0 && (
          <form action={saveConversionAction} className="mt-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-end gap-2">
              <label><span className="mb-0.5 block text-muted">Ad account</span><select className="input !py-1 text-xs" name="accountId">{accounts.map((a) => <option key={a.id} value={a.id}>{a.platform} · {a.name}</option>)}</select></label>
              <label className="min-w-64 flex-1"><span className="mb-0.5 block text-muted">Meta pixel / dataset id · Google conversion action (customers/…/conversionActions/…) · TikTok event source id</span><input className="input !py-1 text-xs" name="destination" required /></label>
            </div>
            <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-5">
              {OUTCOMES.map((o) => <label key={o}><span className="mb-0.5 block text-muted">{EVENT_LABEL[o]}</span><input className="input !py-1 text-xs" name={`e_${o}`} defaultValue={DEFAULT_EVENT.META[o] ?? ""} placeholder="event name (empty = don't send)" /></label>)}
            </div>
            <button className="btn-ghost">Save</button>
          </form>
        )}
      </div>
    </>
  );
}
