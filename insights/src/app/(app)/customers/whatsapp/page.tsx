import Link from "next/link";
import { redirect } from "next/navigation";
import { loadDemoWhatsAppAction } from "@/app/actions/revenue";
import { when } from "@/components/customer-bits";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { isDemoClient } from "@/modules/crm/demo";
import { conversations, summary } from "@/modules/whatsapp/stats";

export const metadata = { title: "WhatsApp" };

const mins = (m: number | null) => (m == null ? "—" : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 6) / 10} h` : `${Math.round(m / 144) / 10} days`);
const ago = (d: Date) => mins(Math.round((Date.now() - +d) / 60_000));

/** WhatsApp conversations arriving through the CRM (Revenect): who is waiting, how fast the team answers, and what it leads to. */
export default async function WhatsApp({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const v = await requireModule("customers");
  if (!canFeature(v, "customers.whatsapp")) redirect("/customers");
  const days = Math.min(365, Math.max(1, Number((await searchParams).days) || 30));
  const since = new Date(Date.now() - days * 86_400_000);
  const where = { clientId: v.clientId, occurredAt: { gte: since }, customer: { mergedIntoId: null, ...(v.access ? { companyId: { in: v.companyIds } } : {}) } };
  const evs = await db.customerEvent.findMany({ where: { ...where, type: { in: ["whatsapp_in", "whatsapp_out", "whatsapp_pricing", "whatsapp_meeting_request"] } }, select: { customerId: true, type: true, occurredAt: true, props: true }, take: 50_000 });
  const ids = [...new Set(evs.map((e) => e.customerId))];
  const meets = await db.customerEvent.findMany({ where: { customerId: { in: ids }, type: { in: ["meeting_booked", "meeting_booking"] }, occurredAt: { gte: since } }, select: { customerId: true, occurredAt: true } });
  const meetings = new Map<string, Date[]>();
  for (const m of meets) meetings.set(m.customerId, [...(meetings.get(m.customerId) ?? []), m.occurredAt]);
  const cs = conversations(evs.map((e) => { const p = (e.props as Record<string, unknown>) ?? {}; return { customerId: e.customerId, type: e.type, at: e.occurredAt, agent: (p.agent as string) ?? null, detail: (p.detail as string) ?? null }; }), meetings);
  const s = summary(cs);
  const people = new Map((await db.customer.findMany({ where: { id: { in: cs.slice(0, 100).map((c) => c.customerId) } }, select: { id: true, name: true, stage: true, intentScore: true } })).map((p) => [p.id, p]));
  const demo = canEdit(v) && (await isDemoClient(v.clientId)) && !(await db.customerEvent.findFirst({ where: { clientId: v.clientId, dedupKey: { startsWith: "crm:demo-wa-" } }, select: { id: true } }));

  return (
    <>
      <PageHeader title="Customers" sub={`WhatsApp conversations from your CRM, last ${days} days`} />
      <CustomersNav active="/customers/whatsapp" />
      {(!cs.length || demo) && (
        <div className="card mb-4 text-sm">
          {cs.length ? "Demo workspace: load sample conversations to see the reports with more data." : "No WhatsApp messages yet."} They arrive with the CRM webhook (Customers → CRM &amp; conversions): <code>{"{ contact_id, from, message, direction: \"inbound\" | \"outbound\", agent }"}</code>.
          {demo && <form action={loadDemoWhatsAppAction} className="mt-2"><button className="btn-ghost">Load demo conversations</button></form>}
        </div>
      )}
      {cs.length > 0 && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              ["Conversations", s.conversations.toLocaleString(), `${s.messagesIn.toLocaleString()} in · ${s.messagesOut.toLocaleString()} out`],
              ["Median reply time", mins(s.medianResponseMins), s.within15 == null ? "" : `${Math.round(s.within15 * 100)}% within 15 min`],
              ["Waiting over 1 hour", String(s.waitingOverHour), "unanswered now"],
              ["Asked about prices", String(s.pricing), "conversations"], ["Asked for a visit", String(s.visitRequests), "conversations"],
              ["Led to a meeting", s.toMeeting == null ? "—" : `${Math.round(s.toMeeting * 100)}%`, "within 14 days"],
            ].map(([l, val, sub]) => <div key={l} className="card !p-3"><div className="text-xs text-muted">{l}</div><div className="text-xl font-semibold tabular-nums">{val}</div><div className="text-xs text-muted">{sub}</div></div>)}
          </div>
          {s.meetingRateAnsweredFast && s.meetingRateAnsweredSlow && (
            <div className="card mb-4 text-sm">
              <b>Reply speed:</b> conversations answered within 15 minutes led to a meeting {Math.round(s.meetingRateAnsweredFast.rate * 100)}% of the time ({s.meetingRateAnsweredFast.n} conversations), those answered after more than an hour {Math.round(s.meetingRateAnsweredSlow.rate * 100)}% ({s.meetingRateAnsweredSlow.n}). <span className="text-muted">An association in your data, not a controlled test — but a strong hint to answer fast.</span>
            </div>
          )}
          <div className="mb-4 grid gap-4 lg:grid-cols-3">
            <div className="card overflow-x-auto lg:col-span-2">
              <h2 className="mb-2 font-semibold">Conversations <span className="text-xs font-normal text-muted">· waiting first</span></h2>
              <table className="tbl">
                <thead><tr><th>Customer</th><th>Last message</th><th>Signals</th><th>Agent</th><th>Status</th></tr></thead>
                <tbody>
                  {cs.slice(0, 100).map((c) => {
                    const p = people.get(c.customerId);
                    return (
                      <tr key={c.customerId}>
                        <td><Link className="hover:underline" href={`/customers/${c.customerId}`}>{p?.name || "Unnamed"}</Link><div className="text-xs text-muted">intent {p?.intentScore ?? 0}</div></td>
                        <td className="max-w-xs truncate text-xs" dir="auto">{c.lastText}</td>
                        <td className="text-xs">{[c.pricing && "💰 prices", c.visitRequests && "📅 visit", c.meetingAfter && "✓ meeting"].filter(Boolean).join(" · ") || "—"}</td>
                        <td className="text-xs">{c.agent ?? "—"}</td>
                        <td className="text-xs">{c.waitingSince ? <span className="text-bad">waiting {ago(c.waitingSince)}</span> : <span className="text-muted">answered · {when(c.lastAt)}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="card overflow-x-auto text-sm">
              <h2 className="mb-2 font-semibold">Agents</h2>
              <table className="tbl text-xs">
                <thead><tr><th>Agent</th><th className="num">Chats</th><th className="num">Median reply</th><th className="num">Waiting</th><th className="num">Meetings</th></tr></thead>
                <tbody>{s.agents.map((a) => <tr key={a.agent}><td>{a.agent}</td><td className="num">{a.conversations}</td><td className="num">{mins(a.medianResponseMins)}</td><td className="num">{a.waiting}</td><td className="num">{a.meetings}</td></tr>)}</tbody>
              </table>
            </div>
          </div>
        </>
      )}
      <div className="flex gap-2 text-xs">{[7, 30, 90].map((d) => <Link key={d} href={`/customers/whatsapp?days=${d}`} className={`pill border ${d === days ? "border-accent text-accent" : "border-line"}`}>{d} days</Link>)}</div>
    </>
  );
}
