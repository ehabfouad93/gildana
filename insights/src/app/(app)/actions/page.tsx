import Link from "next/link";
import { SelectAll } from "@/components/auto-refresh";
import { PageHeader } from "@/components/shell";
import { deleteApprovalAction } from "@/app/actions/approvals";
import { LaunchApproval } from "@/components/approval-buttons";
import { CopyButton } from "@/components/copy";
import { RunAuditButton } from "@/components/rule-forms";
import { TodoBulk, TodoButtons } from "@/components/todo-row";
import { db } from "@/lib/db";
import { followUpStatusAction } from "@/app/actions/personalise";
import { money } from "@/lib/format";
import type { SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { accessWhere, canEdit, canFeature, requireModule } from "@/lib/tenancy";

export const metadata = { title: "To-do" };

const KIND = { pause: "Pause", start: "Switch on", budget: "Change budget of", launch: "New" } as const;
const LEVEL: Record<string, string> = { CAMPAIGN: "campaign", ADSET: "ad set", AD: "ad" };
const STATUS_TONE: Record<string, string> = { applied: "bg-green-100 text-good", dismissed: "bg-slate-100 text-slate-600", failed: "bg-red-100 text-bad", undone: "bg-amber-100 text-amber-800" };

/** What an action does, in words. */
function describe(a: { kind: string; level: string; entityName: string; payload: unknown }, currency: string): string {
  const p = (a.payload ?? {}) as { from?: number; to?: number; percent?: number };
  const base = `${KIND[a.kind as keyof typeof KIND] ?? a.kind} ${LEVEL[a.level] ?? ""} “${a.entityName}”`;
  return a.kind === "budget" && p.to != null ? `${base}: ${money(p.from ?? 0, currency, 0)} → ${money(p.to, currency, 0)}/day (${p.percent && p.percent > 0 ? "+" : ""}${p.percent ?? 0}%)` : base;
}

/**
 * The to-do list: every change the audit and the rules suggest for the live
 * ad accounts. Nothing here has happened yet — a person applies or dismisses
 * each one. History shows what was applied, by whom, and can undo it.
 */
export default async function Actions({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireModule("actions");
  const showApprovals = canFeature(v, "actions.approvals");
  const tab = sp.tab === "history" ? "history" : sp.tab === "approvals" && showApprovals ? "approvals" : "open";
  const accounts = await db.adAccount.findMany({ where: { connection: { clientId: v.clientId }, ...accessWhere(v.access) }, select: { id: true, name: true, platform: true, currency: true } });
  const acc = new Map(accounts.map((a) => [a.id, a]));
  const where = { clientId: v.clientId, accountId: { in: accounts.map((a) => a.id) } };
  const [open, history, users] = await Promise.all([
    db.action.findMany({ where: { ...where, status: "proposed" }, orderBy: [{ priority: "desc" }, { createdAt: "desc" }], take: 300 }),
    tab === "history" ? db.action.findMany({ where: { ...where, status: { not: "proposed" } }, orderBy: { decidedAt: "desc" }, take: 200 }) : [],
    db.user.findMany({ where: { OR: [{ clientId: v.clientId }, { clientId: null }] }, select: { id: true, name: true, email: true } }),
  ]);
  const who = new Map(users.map((u) => [u.id, u.name || u.email]));
  const approvals = showApprovals ? await db.approval.findMany({ where: { clientId: v.clientId, accountId: { in: accounts.map((a) => a.id) } }, orderBy: { createdAt: "desc" }, take: 100 }) : [];
  const awaiting = approvals.filter((a) => a.status === "approved" && !a.launchedAt).length;
  const base = process.env.APP_URL ?? "";
  const canApply = canEdit(v) && canFeature(v, "actions.apply");
  const followUps = tab === "open" ? await db.followUp.findMany({ where: { clientId: v.clientId, status: "open" }, orderBy: { createdAt: "desc" }, take: 30 }) : [];

  const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
  const weekAgo = new Date(Date.now() - 7 * 864e5);
  const done = tab === "open" ? await db.action.findMany({ where: { ...where, status: { not: "proposed" }, decidedAt: { gte: weekAgo } }, orderBy: { decidedAt: "desc" }, take: 8 }) : [];
  const doneToday = done.filter((x) => x.status === "applied" && x.decidedAt && x.decidedAt >= dayStart);
  const waiting = approvals.filter((a) => !a.launchedAt && a.status !== "rejected").slice(0, 6);
  const left = open.length + followUps.length;
  const total = left + doneToday.length;
  const ring = total ? doneToday.length / total : 1;
  const today = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  return (
    <>
      <PageHeader title={tab === "open" ? "Today" : tab === "history" ? "History" : "Client approvals"} sub={tab === "open" ? `${today} · what needs you, picked from the daily audit and your rules` : "Changes suggested for your ad accounts. Nothing happens until someone presses Apply."}>
        {canFeature(v, "actions.rules") && <Link className="btn-ghost" href="/actions/rules">Automation rules</Link>}
        {tab === "open" ? <Link className="btn-ghost" href="/actions?tab=history">History</Link> : <Link className="btn-ghost" href="/actions">← Today</Link>}
        {canEdit(v) && <RunAuditButton />}
      </PageHeader>
      {tab !== "open" && (
        <div className="mb-4 flex gap-1 border-b border-line">
          {([["open", `Open (${open.length})`], ...(showApprovals ? [["approvals", `Approvals${awaiting ? ` (${awaiting} to launch)` : ""}`] as const] : []), ["history", "History"]] as const).map(([k, label]) => (
            <Link key={k} href={k === "open" ? "/actions" : `/actions?tab=${k}`} className={`-mb-px border-b-2 px-3 py-2 text-[14px] ${k === tab ? "border-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>{label}</Link>
          ))}
        </div>
      )}

      {tab === "open" && (
        <>
          <section dir="ltr" className="story mb-4 grid items-center gap-5 md:grid-cols-[auto_1fr_auto]">
            <div className="relative grid h-[72px] w-[72px] place-items-center rounded-full" style={{ background: `conic-gradient(#12B76A ${ring * 360}deg, #E4EDE6 0)` }}>
              <span className="grid h-[58px] w-[58px] place-items-center rounded-full bg-panel text-[15px] font-semibold tabular-nums">{total ? `${doneToday.length}/${total}` : "✓"}</span>
            </div>
            <div>
              <span className="kick">Your list for today</span>
              <h2 className="serif mt-0.5 text-[28px] leading-[1.1] text-forest [&_em]:text-accent">{left ? <>{left} {left === 1 ? "thing" : "things"} left, about <em>{Math.max(5, left * 4)} minutes</em>.</> : <>All clear. <em>Nothing waiting</em> for you.</>}</h2>
              <ul className="mt-2 grid gap-1.5 text-[14.5px]">
                {doneToday.length > 0 && <li className="flex items-start gap-2"><i className="mt-[7px] h-2 w-2 shrink-0 rounded-full bg-[#12B76A]" />Done already: {doneToday.slice(0, 2).map((x) => describe(x, acc.get(x.accountId)?.currency ?? "USD")).join("; ")}{doneToday.length > 2 ? ` and ${doneToday.length - 2} more` : ""}.</li>}
                {!doneToday.length && left > 0 && <li className="flex items-start gap-2"><i className="mt-[7px] h-2 w-2 shrink-0 rounded-full bg-[#3B9EEB]" />{open.length} ad change{open.length === 1 ? "" : "s"} and {followUps.length} team follow-up{followUps.length === 1 ? "" : "s"}. Nothing changes until someone presses the button.</li>}
                {!left && <li className="flex items-start gap-2"><i className="mt-[7px] h-2 w-2 shrink-0 rounded-full bg-[#12B76A]" />The audit runs every day after the accounts sync, and your automation rules add their suggestions here.</li>}
              </ul>
            </div>
            {left > 0 && <div className="note max-md:hidden">“Start with the money leak. The rest can wait till lunch.”<small>your Gildana analyst</small></div>}
          </section>

          <div className="mb-4 grid items-start gap-4 lg:grid-cols-[1.75fr_1fr]">
            <section className="card">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Ad changes</h2>
                <div className="flex items-center gap-2">
                  {open.length > 1 && canApply && <><label className="flex items-center gap-1 text-xs text-muted"><SelectAll form="todo-bulk" /> all</label><TodoBulk canApply={canApply} /></>}
                  <span className={`pill ${open.length ? "bg-[#FDF2DC] text-[#9A6A0C]" : "bg-[#E3F7EC] text-[#0E8A50]"}`}>{open.length} open</span>
                </div>
              </div>
              {!open.length && <p className="py-6 text-center text-sm text-muted">No ad changes waiting. Press “Run audit now” to check the accounts again.</p>}
              <div className="grid gap-2.5">
                {open.map((x) => {
                  const a = acc.get(x.accountId)!;
                  const p = (x.payload ?? {}) as { to?: number };
                  const icon = x.kind === "pause" ? ["❚❚", "#FDECE8", "#B4432F"] : x.kind === "budget" ? ["↑", "#E3F7EC", "#0E8A50"] : x.kind === "start" ? ["▶", "#E4F1FC", "#1F6FB0"] : ["+", "#FDF2DC", "#9A6A0C"];
                  const label = x.kind === "pause" ? `Pause ${LEVEL[x.level] ?? ""}` : x.kind === "budget" && p.to != null ? `Change budget to ${money(p.to, a.currency, 0)} / day` : x.kind === "start" ? "Switch on" : "Apply";
                  return (
                    <div key={x.id} id={`a-${x.id}`} className="flex scroll-mt-6 gap-3 rounded-xl border border-line p-3.5 target:bg-mint">
                      {canApply && open.length > 1 && <input type="checkbox" name="ids" value={x.id} form="todo-bulk" aria-label="Select" className="mt-3 self-start" />}
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[13px] font-bold tracking-[-0.15em]" style={{ background: icon[1], color: icon[2] }}>{icon[0]}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold">{describe(x, a.currency)}</div>
                            <div className="text-[13px] text-muted"><span className="me-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: PLATFORM_META[a.platform].color }} />{PLATFORM_META[a.platform].label} · {a.name} · suggested {x.createdAt.toISOString().slice(0, 10)}</div>
                          </div>
                          <TodoButtons id={x.id} status={x.status} canApply={canApply} what={describe(x, a.currency)} applyLabel={label} />
                        </div>
                        <div className="mt-2 inline-block rounded-lg bg-bg px-2.5 py-1 text-[13px]">Why: {x.reason}{x.source.startsWith("rule:") ? " · your rule" : x.source ? ` · ${x.source}` : ""}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="card">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="font-semibold">Team follow-ups</h2>
                <span className="pill bg-[#E4F1FC] text-[#1F6FB0]">From the CRM</span>
              </div>
              {!followUps.length && <p className="py-6 text-center text-sm text-muted">No follow-ups open. They come from Customers → Next actions.</p>}
              <ul>
                {followUps.map((f) => {
                  const ini = f.title.replace(/^(call|send|answer|message|follow up with|remind)\s+/i, "").split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
                  return (
                    <li key={f.id} className="flex items-start gap-3 border-b border-line py-2.5 last:border-0">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E3F7EC] text-xs font-bold text-[#0E8A50]">{ini || "•"}</span>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">{f.title}</div>
                        {f.detail && <div className="line-clamp-2 whitespace-pre-line text-[13px] text-muted">{f.detail}</div>}
                        <div className="mt-0.5 text-xs">{(f.evidence as { label: string; href: string }[]).map((e) => <Link key={e.href} className="me-3 text-accent hover:underline" href={e.href}>{e.label} →</Link>)}</div>
                      </div>
                      {canEdit(v) && (
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <form action={followUpStatusAction}><input type="hidden" name="id" value={f.id} /><input type="hidden" name="status" value="done" /><button className="btn-ghost !px-2 !py-0.5 text-xs">Done</button></form>
                          <form action={followUpStatusAction}><input type="hidden" name="id" value={f.id} /><input type="hidden" name="status" value="dismissed" /><button className="text-xs text-muted hover:underline">Dismiss</button></form>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          {showApprovals && waiting.length > 0 && (
            <section className="card mb-4 overflow-x-auto">
              <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                <div><h2 className="font-semibold">Waiting for the client</h2><p className="text-xs text-muted">They open the link without an account and approve, reject or ask for changes.</p></div>
                <Link className="text-sm text-accent hover:underline" href="/actions?tab=approvals">All approvals →</Link>
              </div>
              <table className="tbl">
                <thead><tr><th>Request</th><th>Status</th><th>Client&apos;s answer</th><th>Link</th></tr></thead>
                <tbody>
                  {waiting.map((a) => (
                    <tr key={a.id}>
                      <td className="!whitespace-normal"><div className="font-medium">{a.title}</div><div className="text-xs text-muted">sent {a.createdAt.toISOString().slice(0, 10)}</div></td>
                      <td><span className={`pill ${a.status === "approved" ? "bg-[#E3F7EC] text-[#0E8A50]" : a.status === "changes" ? "bg-[#E4F1FC] text-[#1F6FB0]" : "bg-[#EEF1EE] text-[#55625B]"}`}>{a.status === "approved" ? "Approved" : a.status === "changes" ? "Changes asked" : "Not yet"}</span></td>
                      <td className="!whitespace-normal text-sm" dir="auto">{a.comment ? `“${a.comment}”` : "—"}</td>
                      <td>{canEdit(v) && a.status === "approved" ? <LaunchApproval id={a.id} title={a.title} /> : <CopyButton text={`${base}/a/${a.token}`} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {done.length > 0 && (
            <section className="card overflow-x-auto">
              <div className="mb-2 flex items-center justify-between gap-2"><h2 className="font-semibold">Done this week</h2><Link className="text-sm text-accent hover:underline" href="/actions?tab=history">Full history →</Link></div>
              <table className="tbl">
                <thead><tr><th>When</th><th>Change</th><th>Account</th><th>Result</th><th>By</th></tr></thead>
                <tbody>
                  {done.map((x) => {
                    const a = acc.get(x.accountId);
                    return (
                      <tr key={x.id}>
                        <td className="text-[13px]">{x.decidedAt && x.decidedAt >= dayStart ? `Today ${x.decidedAt.toTimeString().slice(0, 5)}` : x.decidedAt?.toLocaleDateString("en-GB", { weekday: "short" })}</td>
                        <td className="!whitespace-normal">{describe(x, a?.currency ?? "USD")}</td>
                        <td className="text-[13px]">{a ? `${PLATFORM_META[a.platform].label} · ${a.name}` : "—"}</td>
                        <td><span className={`pill ${x.status === "applied" ? "bg-[#E3F7EC] text-[#0E8A50]" : x.status === "failed" ? "bg-[#FDECE8] text-[#B4432F]" : x.status === "undone" ? "bg-[#FDF2DC] text-[#9A6A0C]" : "bg-[#EEF1EE] text-[#55625B]"}`}>{x.status === "applied" ? "Applied" : x.status === "dismissed" ? "Dismissed" : x.status === "undone" ? "Undone" : x.status === "failed" ? "Failed" : x.status}</span></td>
                        <td className="text-[13px]">{x.decidedById ? who.get(x.decidedById) ?? "—" : "Auto"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}

      {tab === "approvals" && (
        <div className="card overflow-x-auto">
          <p className="mb-3 text-xs text-muted">Launches sent to the client. They open the link without an account and approve, reject or ask for changes. An approved one is launched here, exactly as it was approved.</p>
          <table className="tbl">
            <thead><tr><th>Request</th><th>Status</th><th>Client&apos;s answer</th><th>Link</th><th /></tr></thead>
            <tbody>
              {approvals.map((a) => (
                <tr key={a.id}>
                  <td className="!whitespace-normal"><div className="font-medium">{a.title}</div><div className="text-xs text-muted">{acc.get(a.accountId)?.name} · sent {a.createdAt.toISOString().slice(0, 10)}{a.createdById ? ` by ${who.get(a.createdById) ?? "—"}` : ""}</div></td>
                  <td><span className={`pill ${a.launchedAt ? "bg-green-100 text-good" : a.status === "approved" ? "bg-emerald-100 text-emerald-800" : a.status === "rejected" ? "bg-red-100 text-bad" : a.status === "changes" ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-800"}`}>{a.launchedAt ? "launched" : a.status === "changes" ? "changes requested" : a.status}</span></td>
                  <td className="!whitespace-normal text-xs">{a.decidedAt ? <><b>{a.contactName}</b> · {a.decidedAt.toISOString().slice(0, 10)}{a.comment && <div className="text-muted" dir="auto">{a.comment}</div>}</> : <span className="text-muted">not yet</span>}{a.launchNote && <div className="text-muted">{a.launchNote}</div>}</td>
                  <td><div className="flex items-center gap-1"><input className="input !w-56 !py-1 font-mono text-xs" readOnly value={`${base}/a/${a.token}`} /><CopyButton text={`${base}/a/${a.token}`} /></div></td>
                  <td>
                    <div className="flex items-center justify-end gap-2">
                      {canEdit(v) && a.status === "approved" && !a.launchedAt && <LaunchApproval id={a.id} title={a.title} />}
                      {canEdit(v) && !a.launchedAt && <form action={deleteApprovalAction}><input type="hidden" name="id" value={a.id} /><button className="text-xs text-bad hover:underline">Delete</button></form>}
                    </div>
                  </td>
                </tr>
              ))}
              {!approvals.length && <tr><td colSpan={5} className="text-muted">No approval requests yet. Use “Send for client approval” when creating a split-test campaign, a mixed audience or an ad grid.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === "history" && (
        <div className="card overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>When</th><th>Change</th><th>Account</th><th>Result</th><th>By</th><th /></tr></thead>
            <tbody>
              {history.map((x) => {
                const a = acc.get(x.accountId);
                return (
                  <tr key={x.id}>
                    <td className="text-xs">{x.decidedAt?.toISOString().slice(0, 16).replace("T", " ")}</td>
                    <td className="!whitespace-normal"><div>{describe(x, a?.currency ?? "USD")}</div><div className="text-xs text-muted">{x.error || x.reason}</div></td>
                    <td className="text-xs">{a?.name}</td>
                    <td><span className={`pill ${STATUS_TONE[x.status] ?? "bg-bg text-muted"}`}>{x.status}</span></td>
                    <td className="text-xs">{x.decidedById ? who.get(x.decidedById) ?? "—" : "—"}</td>
                    <td><TodoButtons id={x.id} status={x.status} canApply={canApply} what={describe(x, a?.currency ?? "USD")} /></td>
                  </tr>
                );
              })}
              {!history.length && <tr><td colSpan={6} className="text-muted">No changes yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
