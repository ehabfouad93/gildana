import Link from "next/link";
import { Fragment } from "react";
import { notFound } from "next/navigation";
import { addDestinationAction, audienceStatusAction, destinationAction, evaluateNowAction, saveAudienceAction } from "@/app/actions/customer-audiences";
import { ConfirmButton } from "@/components/confirm-button";
import { StagePill, ScoreBar, when } from "@/components/customer-bits";
import { CustomersNav } from "@/components/customers-nav";
import { RuleBuilder } from "@/components/rule-builder";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { accessWhere, canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";
import { SUPPORTED } from "@/modules/activation/adapters";
import { parseRule, type Group } from "@/modules/audiences/rules";
import { EVENT_LABEL, STAGES, STAGE_LABEL } from "@/modules/customers/profile";

export const metadata = { title: "Audience" };

const OUTCOMES = [["lead", "Leads"], ["qualified", "Qualified"], ["meeting_booked", "Meetings booked"], ["meeting_attended", "Meetings attended"], ["reservation", "Reservations"], ["purchase", "Purchases"]] as const;
const EVENTS = ["lead", "crm_lead", "qualified", "meeting_booked", "meeting_attended", "meeting_no_show", "reservation", "purchase", "lost", "project_view", "unit_view", "price_view", "payment_plan_view", "brochure_download", "video_play", "video_complete", "form_submit", "whatsapp_click", "call_click", "meeting_booking", "whatsapp_in", "whatsapp_pricing", "whatsapp_meeting_request"];

export default async function AudiencePage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireModule("customers");
  const { id } = await params;
  const isNew = id === "new";
  const a = isNew ? null : await db.audience.findFirst({ where: { id, clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) } });
  if (!isNew && !a) notFound();
  const edit = canEdit(v) && canFeature(v, "customers.audiences") && !a?.journeyId;
  const activate = canEdit(v) && canFeature(v, "customers.activate");

  const [projects, others, companies, accounts] = await Promise.all([
    db.project.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.audience.findMany({ where: { clientId: v.clientId, ...(a ? { id: { not: a.id } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.adAccount.findMany({ where: { connection: { clientId: v.clientId }, enabled: true, platform: { in: SUPPORTED }, ...accessWhere(v.access) }, orderBy: [{ platform: "asc" }, { name: "asc" }], select: { id: true, name: true, platform: true } }),
  ]);
  const initial: Group = a ? parseRule(a.rule) : { op: "and", items: [{ kind: "event", type: "payment_plan_view", days: 30 }] };
  const builder = {
    projects: projects.map((p) => ({ value: p.id, label: p.name })), audiences: others.map((o) => ({ value: o.id, label: o.name })),
    events: EVENTS.map((e) => ({ value: e, label: EVENT_LABEL[e] ?? e })), stages: STAGES.map((s) => ({ value: s, label: STAGE_LABEL[s] })),
  };

  const [members, dests, perf] = a ? await Promise.all([
    db.audienceMember.findMany({ where: { audienceId: a.id, leftAt: null }, orderBy: { enteredAt: "desc" }, take: 50, include: { customer: { select: { id: true, name: true, stage: true, intentScore: true, nextProb: true, nextStep: true } } } }),
    db.audienceDestination.findMany({ where: { audienceId: a.id }, include: { account: { select: { name: true } }, batches: { orderBy: { startedAt: "desc" }, take: 5 } } }),
    db.$queryRaw<{ type: string; n: bigint }[]>`
      SELECT e.type, count(DISTINCT e."customerId") AS n FROM "AudienceMember" m
      JOIN "CustomerEvent" e ON e."customerId" = m."customerId" AND e."occurredAt" >= m."enteredAt"
      WHERE m."audienceId" = ${a.id} AND e.type IN ('lead', 'crm_lead', 'qualified', 'meeting_booked', 'meeting_attended', 'reservation', 'purchase') GROUP BY 1`,
  ]) : [[], [], []];
  const outcome = (t: string) => Number(perf.find((p) => p.type === t)?.n ?? 0) + (t === "lead" ? Number(perf.find((p) => p.type === "crm_lead")?.n ?? 0) : 0);
  const free = accounts.filter((acc) => !dests.some((d) => d.accountId === acc.id));

  return (
    <>
      <PageHeader title={a?.name ?? "New audience"} sub={a ? `${a.size.toLocaleString()} people · updated ${a.lastEvaluatedAt ? when(a.lastEvaluatedAt) : "never"}${a.journeyId ? " · managed by a journey" : ""}` : "Combine events, visits, stages, scores and consent with AND / OR"}>
        {a && <form action={evaluateNowAction}><input type="hidden" name="id" value={a.id} /><button className="btn-ghost">Update now</button></form>}
        <Link className="btn-ghost" href={a?.journeyId ? `/customers/journeys/${a.journeyId}` : "/customers/audiences"}>← Back</Link>
      </PageHeader>
      <CustomersNav active="/customers/audiences" />

      <form action={saveAudienceAction} className="card mb-4 space-y-3 text-sm">
        {a && <input type="hidden" name="id" value={a.id} />}
        <div className="flex flex-wrap gap-3">
          <label className="min-w-56 flex-1"><span className="mb-1 block text-xs text-muted">Name</span><input className="input" name="name" defaultValue={a?.name} required disabled={!edit} /></label>
          <label><span className="mb-1 block text-xs text-muted">Company</span>
            <select className="input" name="companyId" defaultValue={a?.companyId ?? ""} disabled={!edit}>{!v.access && <option value="">All companies</option>}{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
          <label><span className="mb-1 block text-xs text-muted">Consent needed to send to ads</span>
            <select className="input" name="consentPurpose" defaultValue={a?.consentPurpose ?? "ads"} disabled={!edit}><option value="ads">Ads</option><option value="marketing">Marketing</option></select>
          </label>
        </div>
        <label className="block"><span className="mb-1 block text-xs text-muted">Description</span><input className="input" name="description" defaultValue={a?.description} disabled={!edit} /></label>
        <RuleBuilder initial={initial} companyId={a?.companyId ?? ""} readOnly={!edit} {...builder} />
        {edit && <button className="btn">{a ? "Save and update" : "Create audience"}</button>}
      </form>

      {a && (
        <>
          <div className="mb-4 grid gap-4 lg:grid-cols-3">
            <div className="card lg:col-span-2">
              <h2 className="mb-1 font-semibold">Ad platforms</h2>
              <p className="mb-3 text-xs text-muted">Kept in sync: people who enter are added, people who leave, withdraw consent or are deleted are removed. Use it in ad sets as an include or exclude — it appears in the campaign wizard&apos;s audience list.</p>
              <div className="space-y-3">
                {dests.map((d) => (
                  <div key={d.id} className="rounded-lg border border-line p-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{d.platform} · {d.account.name}</span>
                      <span className={`text-xs ${d.status === "error" ? "text-bad" : d.status === "ok" ? "text-good" : "text-muted"}`}>{d.status === "ok" ? `● synced ${d.lastSyncAt ? when(d.lastSyncAt) : ""}` : d.status === "error" ? `⚠ ${d.lastError}` : d.status}</span>
                    </div>
                    <div className="mt-1 text-xs">
                      Sent {d.sentCount.toLocaleString()} people (hashed) ·{" "}
                      {d.matchedLow != null ? <b>{d.platform === "META" && d.matchedHigh ? `${d.matchedLow.toLocaleString()}–${d.matchedHigh.toLocaleString()}` : d.matchedLow.toLocaleString()} matched, as reported by {d.platform.toLowerCase()}</b> : <span className="text-muted">{d.matchNote || "the platform hasn't reported matches"}</span>}
                      {d.externalId && <span className="text-muted"> · id {d.externalId.slice(-24)}</span>}
                    </div>
                    <details className="mt-1 text-xs"><summary className="cursor-pointer text-muted">Sync history</summary>
                      <ul className="mt-1 space-y-0.5">{d.batches.map((b) => <li key={b.id}>{when(b.startedAt)} · {b.status === "ok" ? `+${b.added} / −${b.removed}${b.skippedNoConsent ? ` · ${b.skippedNoConsent} without consent` : ""}${b.skippedNoContact ? ` · ${b.skippedNoContact} without phone/email` : ""}` : <span className="text-bad">{b.error || b.status}</span>}</li>)}</ul>
                    </details>
                    {activate && (
                      <div className="mt-2 flex gap-3 text-xs">
                        <form action={destinationAction}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="op" value={d.status === "paused" ? "resume" : "sync"} /><button className="text-accent hover:underline">{d.status === "paused" ? "Resume" : "Sync now"}</button></form>
                        {d.status !== "paused" && <form action={destinationAction}><input type="hidden" name="id" value={d.id} /><input type="hidden" name="op" value="pause" /><button className="text-muted hover:underline">Stop syncing</button></form>}
                        {d.platform === "META" && d.externalId && <Link className="hover:underline" href={`/campaigns/new?account=${d.accountId}&include=${d.id}`}>Create a campaign for it →</Link>}
                      </div>
                    )}
                  </div>
                ))}
                {!dests.length && <p className="text-sm text-muted">Not synced to any ad account.</p>}
              </div>
              {activate && free.length > 0 && (
                <form action={addDestinationAction} className="mt-3 flex flex-wrap items-end gap-2 text-sm">
                  <input type="hidden" name="id" value={a.id} />
                  <label><span className="mb-1 block text-xs text-muted">Sync to</span><select className="input" name="accountId">{free.map((acc) => <option key={acc.id} value={acc.id}>{acc.platform} · {acc.name}</option>)}</select></label>
                  <button className="btn">Sync</button>
                </form>
              )}
            </div>
            <div className="card text-sm">
              <h2 className="mb-1 font-semibold">Since they entered</h2>
              <p className="mb-2 text-xs text-muted">People in this audience (now or before) who did this after entering it. Attributed, not proof the audience caused it.</p>
              <dl className="grid grid-cols-[1fr_auto] gap-y-1">{OUTCOMES.map(([t, l]) => <Fragment key={t}><dt>{l}</dt><dd className="text-end tabular-nums">{outcome(t).toLocaleString()}</dd></Fragment>)}</dl>
              {edit && (
                <div className="mt-4 flex gap-3 text-xs">
                  <form action={audienceStatusAction}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="op" value="toggle" /><button className="hover:underline">{a.status === "active" ? "Pause updates" : "Resume updates"}</button></form>
                  <form action={audienceStatusAction}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="op" value="delete" /><ConfirmButton className="text-bad hover:underline" message="Delete this audience?">Delete</ConfirmButton></form>
                </div>
              )}
            </div>
          </div>

          <div className="card overflow-x-auto">
            <h2 className="mb-2 font-semibold">Members <span className="text-xs font-normal text-muted">· newest 50 of {a.size.toLocaleString()}</span></h2>
            <table className="tbl">
              <thead><tr><th>Customer</th><th>Stage</th><th>Intent</th><th>Likely next</th><th>Entered</th></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td><Link className="hover:underline" href={`/customers/${m.customer.id}`}>{m.customer.name || "Unnamed"}</Link></td>
                    <td><StagePill stage={m.customer.stage} /></td>
                    <td><ScoreBar value={m.customer.intentScore} /></td>
                    <td className="text-xs">{m.customer.nextProb != null ? `${STAGE_LABEL[m.customer.nextStep as keyof typeof STAGE_LABEL] ?? m.customer.nextStep} · ${Math.round(m.customer.nextProb * 100)}%` : <span className="text-muted">—</span>}</td>
                    <td className="text-xs text-muted">{when(m.enteredAt)}</td>
                  </tr>
                ))}
                {!members.length && <tr><td colSpan={5} className="text-muted">Nobody matches right now.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
