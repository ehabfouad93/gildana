import Link from "next/link";
import { followUpAction, messageAudienceAction } from "@/app/actions/personalise";
import { StagePill } from "@/components/customer-bits";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { FOLLOW_UP, planWorkspace } from "@/modules/personalise/plan";
import { ACTIONS, MESSAGE_LABEL, type ActionKey, type MessageStage } from "@/modules/personalise/rules";

export const metadata = { title: "Next actions" };

/** One next best action per person — sales, WhatsApp or the right ad message — with the reasons. */
export default async function NextActions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const v = await requireModule("customers");
  const plan = await planWorkspace(v.clientId, v.access ? v.companyIds : null);
  const by = new Map<ActionKey, typeof plan>();
  for (const p of plan) by.set(p.action, [...(by.get(p.action) ?? []), p]);
  const ads = new Map<MessageStage, number>();
  for (const p of plan) if (p.action === "ads" && p.message) ads.set(p.message, (ads.get(p.message) ?? 0) + 1);
  const pick = (sp.action as ActionKey) && by.has(sp.action as ActionKey) ? (sp.action as ActionKey) : (["whatsapp_reply", "call_now", "rebook", "after_visit", "contract", "remind_meeting", "ads"] as ActionKey[]).find((a) => by.has(a)) ?? "ads";
  const list = (by.get(pick) ?? []).sort((a, b) => b.priority - a.priority || (b.purchaseProb ?? 0) - (a.purchaseProb ?? 0) || b.intent - a.intent).slice(0, 100);
  const approved = await db.contentAsset.groupBy({ by: ["stage"], where: { clientId: v.clientId, status: "approved" }, _count: true });
  const nApproved = (m: string) => approved.find((a) => a.stage === m)?._count ?? 0;
  const edit = canEdit(v);

  return (
    <>
      <PageHeader title="Customers" sub="What to do next with each person — from their stage, signals, model scores, consent and when they were last contacted" />
      <CustomersNav active="/customers/next-actions" />
      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(Object.keys(ACTIONS) as ActionKey[]).filter((a) => by.has(a)).map((a) => (
          <Link key={a} href={`/customers/next-actions?action=${a}`} className={`card !p-3 ${a === pick ? "ring-2 ring-accent" : ""}`}>
            <div className="text-xs text-muted">{ACTIONS[a].label}</div>
            <div className="text-xl font-semibold tabular-nums">{by.get(a)!.length.toLocaleString()}</div>
            <div className="text-xs text-muted">{ACTIONS[a].channel === "sales" ? "sales team" : ACTIONS[a].channel === "whatsapp" ? "WhatsApp" : ACTIONS[a].channel === "ads" ? "ads" : "no contact"}</div>
          </Link>
        ))}
      </div>

      {pick === "ads" && (
        <div className="card mb-4 overflow-x-auto text-sm">
          <h2 className="mb-2 font-semibold">Ad messages by where people are</h2>
          <table className="tbl">
            <thead><tr><th>Message</th><th className="num">People</th><th className="num">Approved creatives</th><th /></tr></thead>
            <tbody>
              {[...ads.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => (
                <tr key={m}>
                  <td>{MESSAGE_LABEL[m]}</td><td className="num">{n.toLocaleString()}</td>
                  <td className="num">{nApproved(m) ? nApproved(m) : <Link className="text-bad hover:underline" href={`/creatives/library?stage=${m}`}>none — approve some</Link>}</td>
                  <td className="text-end">{edit && canFeature(v, "customers.audiences") && <form action={messageAudienceAction}><input type="hidden" name="message" value={m} /><button className="text-xs text-accent hover:underline">Create the audience →</button></form>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted">The audience updates itself; sync it to an ad account and use it with this message&apos;s approved creatives (or add it to a journey).</p>
        </div>
      )}

      <div className="card overflow-x-auto">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{ACTIONS[pick].label} <span className="text-xs font-normal text-muted">· top {list.length} of {(by.get(pick) ?? []).length.toLocaleString()}</span></h2>
          {edit && FOLLOW_UP[pick] && <form action={followUpAction}><input type="hidden" name="action" value={pick} /><button className="btn">Add to the team&apos;s to-do list</button></form>}
        </div>
        <table className="tbl">
          <thead><tr><th>Customer</th><th>Stage</th><th className="num">Intent</th><th className="num">Chance to buy</th><th>Why</th></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td><Link className="hover:underline" href={`/customers/${p.id}`}>{p.name || "Unnamed"}</Link></td>
                <td><StagePill stage={p.stage} /></td>
                <td className="num">{p.intent}</td>
                <td className="num">{p.purchaseProb != null ? `${Math.round(p.purchaseProb * 100)}%` : "—"}</td>
                <td className="!whitespace-normal text-xs">{p.message ? <b>{MESSAGE_LABEL[p.message]}: </b> : null}{p.why.join(" · ")}</td>
              </tr>
            ))}
            {!list.length && <tr><td colSpan={5} className="text-muted">Nobody.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
