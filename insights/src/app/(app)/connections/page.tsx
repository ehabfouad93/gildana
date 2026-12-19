import { AutoRefresh, SelectAll } from "@/components/auto-refresh";
import { ConfirmButton } from "@/components/confirm-button";
import { assignAccountAction, bulkAccountsAction, syncAllAction, removeAccountsAction, removeConnectionAction, syncNowAction, toggleAccountAction } from "@/app/actions/accounts";
import { PageHeader } from "@/components/shell";
import { ShareAccess } from "@/components/share-access";
import { shareInfo } from "@/lib/share-info";
import { db } from "@/lib/db";
import { THROTTLED } from "@/lib/jobs";
import type { SP } from "@/lib/page";
import { PLATFORMS, PLATFORM_META } from "@/lib/platforms";
import { accessWhere, canEdit, companyWhere, requireModule } from "@/lib/tenancy";
import { demoEnabled, liveConnector } from "@/platforms";

export const metadata = { title: "Ad accounts" };

const TILE: Record<string, string> = { META: "M", GOOGLE: "G", TIKTOK: "T", LINKEDIN: "in", SNAPCHAT: "S", DV360: "DV", STACKADAPT: "SA" };

export default async function Connections({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireModule("connections");
  const edit = canEdit(v);
  // Users limited to some companies see only those companies' accounts and can't reorganise them.
  const limited = !!v.access;
  const organise = edit && !limited;
  const [companies, conns] = await Promise.all([
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" } }),
    db.adConnection.findMany({
      where: { clientId: v.clientId }, orderBy: { createdAt: "asc" },
      include: { accounts: { where: accessWhere(v.access), orderBy: { name: "asc" }, include: { syncRuns: { orderBy: { createdAt: "desc" }, take: 1 } } } },
    }),
  ]);
  const share = shareInfo();
  const claims = await db.accountClaim.findMany({ where: { clientId: v.clientId, status: { not: "approved" } }, orderBy: { createdAt: "desc" }, take: 20 });
  // Sync status per account: running now, or its place in the (global) queue.
  const jobs = await db.syncRun.findMany({ where: { status: { in: ["QUEUED", "RUNNING"] } }, orderBy: [{ priority: "desc" }, { createdAt: "asc" }], select: { accountId: true, status: true, error: true, runAfter: true, attempts: true }, take: 2000 });
  const running = new Set(jobs.filter((j) => j.status === "RUNNING").map((j) => j.accountId));
  // A part that failed waits in the queue for its retry; show why, instead of a plain "queued".
  const retrying = new Map<string, { error: string; at: Date; attempts: number }>();
  for (const j of jobs) if (j.status === "QUEUED" && j.error && !retrying.has(j.accountId)) retrying.set(j.accountId, { error: j.error, at: j.runAfter, attempts: j.attempts });
  const parts = new Map<string, number>();
  const place = new Map<string, number>();
  for (const j of jobs) {
    parts.set(j.accountId, (parts.get(j.accountId) ?? 0) + 1);
    if (j.status === "QUEUED" && !running.has(j.accountId) && !place.has(j.accountId)) place.set(j.accountId, place.size + 1);
  }

  return (
    <>
      <AutoRefresh active={parts.size > 0 && conns.some((c) => c.accounts.some((a) => parts.has(a.id)))} />
      <PageHeader title="Ad accounts" sub="Log in once per platform and tick the accounts to include. Every account then syncs by itself every 15 minutes." share={false}>
        {edit && conns.some((c) => c.accounts.length) && <form action={syncAllAction}><button className="btn">↻ Sync all accounts</button></form>}
      </PageHeader>
      {typeof sp.error === "string" && <div className="card mb-4 border-red-200 bg-red-50 text-sm text-bad">Connection failed: {sp.error}</div>}
      {typeof sp.connected === "string" && <div className="card mb-4 border-green-200 bg-green-50 text-sm text-good">Connected. All ad accounts are syncing now — the latest 30 days first, then older history. You can put them in companies any time.</div>}
      {!companies.length && <div className="card mb-4 text-sm">Create a company first on the <a className="text-accent underline" href="/companies">Companies</a> page.</div>}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {PLATFORMS.map((p) => {
          const meta = PLATFORM_META[p];
          const live = !!liveConnector(p);
          const list = conns.filter((c) => c.platform === p);
          const n = list.reduce((k, c) => k + c.accounts.length, 0);
          const viaUs = list.length > 0 && list.every((c) => c.agencySourceId);
          return (
            <div key={p} className="flex items-center gap-3 rounded-[14px] border border-line bg-panel px-3.5 py-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-[13px] font-bold text-white" style={{ background: meta.color }}>{TILE[p]}</span>
              <div className="min-w-0 flex-1">
                <b className="block truncate">{meta.label}</b>
                <span className="text-[13px] text-muted">{list.length ? `${viaUs ? "via Gildana" : `${list.length} login${list.length === 1 ? "" : "s"}`} · ${n} account${n === 1 ? "" : "s"}` : live ? "Not connected" : v.isAdmin ? <a className="text-accent underline" href="/admin/platforms">Add app keys</a> : "Coming soon"}</span>
              </div>
              {edit && (live || demoEnabled()) && (
                <span className="flex shrink-0 flex-col items-end gap-1">
                  {live && <a className={list.length ? "btn-ghost !py-1 text-sm" : "btn !py-1 text-sm"} href={`/api/oauth/${meta.slug}/start`}>{list.length ? "+ Login" : "Connect"}</a>}
                  {live && p === "META" && <a className="text-[11px] text-muted hover:underline" href={`/api/oauth/${meta.slug}/start?write=1`} title="Also grants ads_management so the dashboard can create paused interest split-test ad sets">with split tests</a>}
                  {demoEnabled() && <a className={live ? "text-[11px] text-muted hover:underline" : "btn-ghost !py-1 text-sm"} href={`/api/oauth/${meta.slug}/start?demo=1`}>{live ? "+ demo login" : "+ Demo login"}</a>}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {share.length > 0 && companies.length > 0 && edit && (
        <details className="mb-4 rounded-[14px] border border-[#CFEBDB] bg-[#F1FAF4] p-4" open={claims.length > 0}>
          <summary className="cursor-pointer font-semibold">↗ Rather not log in? Share access with Gildana instead<span className="block text-[13px] font-normal text-muted">Add Gildana as a partner in your Business Manager. We see the account and an admin approves it here.</span></summary>
          <div className="mt-3"><ShareAccess platforms={share} companies={companies.map((c) => ({ id: c.id, name: c.name }))} /></div>
          {claims.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm">
              {claims.map((c) => (
                <li key={c.id}>
                  {PLATFORM_META[c.platform].label} · {c.name || c.externalId} — {c.status === "pending" ? (c.visible ? "Gildana can see it; waiting for approval" : "waiting for you to share it with Gildana") : c.status === "rejected" ? `declined${c.note ? `: ${c.note}` : ""}` : "added"}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}

      <div className="space-y-4">
        {conns.filter((c) => !limited || c.accounts.length).sort((x, y) => PLATFORMS.indexOf(x.platform) - PLATFORMS.indexOf(y.platform)).map((c) => {
          const meta = PLATFORM_META[c.platform];
          const bulk = organise && c.accounts.length > 1;
          return (
            <section key={c.id} className="card !p-0 overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[13px] font-bold text-white" style={{ background: meta.color }}>{TILE[c.platform]}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><b>{meta.label} · {c.label || c.externalUser || "Login"}</b>
                    {c.agencySourceId && <span className="pill bg-[#E4F1FC] text-[#1F6FB0]">via Gildana</span>}
                    {c.isDemo && <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">demo</span>}
                    {c.status !== "active" && <span className="pill bg-[#FDECE8] text-[#B4432F]">{c.status}</span>}
                  </div>
                  <div className="text-[13px] text-muted">{c.accounts.length} ad account{c.accounts.length === 1 ? "" : "s"} · connected {c.createdAt.toISOString().slice(0, 10)}{c.expiresAt ? ` · token expires ${c.expiresAt.toISOString().slice(0, 10)}` : ""}{c.platform === "META" && !c.isDemo ? (c.scopes.split(",").includes("ads_management") ? " · split tests allowed" : " · read-only") : ""}</div>
                  {c.lastError && <div className="text-xs text-bad">{c.lastError}</div>}
                </div>
                <div className="ms-auto flex flex-wrap items-center gap-2">
                  {c.status !== "active" && edit && !c.isDemo && liveConnector(c.platform) && <a className="btn !py-1" href={`/api/oauth/${meta.slug}/start`}>Log in again</a>}
                  {organise && !c.agencySourceId && <a className="btn-ghost !py-1 text-sm" href={`/connections/choose?conn=${c.id}`}>Choose accounts</a>}
                  {organise && <form action={removeConnectionAction}><input type="hidden" name="connectionId" value={c.id} /><button className="text-sm text-bad hover:underline">Remove login</button></form>}
                </div>
              </div>
              {bulk && (
                <form id={`bulk-${c.id}`} action={bulkAccountsAction} className="mx-4 mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-forest px-3 py-2 text-sm text-white [&_.btn-ghost]:!border-white/20 [&_.btn-ghost]:!bg-transparent [&_.btn-ghost]:!text-white">
                  <span className="text-white/70">With ticked accounts:</span>
                  <select name="companyId" className="rounded-lg bg-[#C6F36B] px-2 py-1 font-semibold text-forest" defaultValue="" aria-label="Company">
                    <option value="">Unassigned</option>
                    {companies.map((co) => <option key={co.id} value={co.id}>{co.name}</option>)}
                  </select>
                  <button name="op" value="assign" className="btn-ghost !py-1">Assign to company</button>
                  <button name="op" value="sync" className="btn-ghost !py-1">Sync now</button>
                  <button name="op" value="disable" className="btn-ghost !py-1">Disable</button>
                  <button name="op" value="enable" className="btn-ghost !py-1">Enable</button>
                  <ConfirmButton name="op" value="remove" className="btn-ghost !py-1 !text-[#FFB4A6]" message="Remove the ticked accounts from the dashboard? Their synced numbers here are deleted. Nothing changes on the ad platform, and you can add them back from “Choose accounts”.">Remove</ConfirmButton>
                </form>
              )}
              <div className="overflow-x-auto px-2 pb-2">
                <table className="tbl">
                  <thead><tr>{bulk && <th className="!w-8"><SelectAll form={`bulk-${c.id}`} /></th>}<th>Ad account</th><th>Currency</th><th>Company</th><th>Status</th><th>Last sync</th><th /></tr></thead>
                  <tbody>
                    {c.accounts.map((a) => {
                      const r = retrying.get(a.id);
                      const at = (d: Date) => (d > new Date() ? `at ${d.toISOString().slice(11, 16)} UTC` : "now");
                      const status = running.has(a.id) ? <span className="pill bg-[#E4F1FC] text-[#1F6FB0]">Syncing{(parts.get(a.id) ?? 0) > 1 ? ` · ${(parts.get(a.id) ?? 1) - 1} more part${(parts.get(a.id) ?? 1) > 2 ? "s" : ""}` : ""}</span>
                        : r && r.error.includes(THROTTLED) ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]" title={`${r.error}\nToo many calls to this account; it continues by itself.`}>Rate limit · resumes {at(r.at)}</span>
                        : r ? <span className="block max-w-72 whitespace-normal" title={r.error}><span className="pill bg-[#FDECE8] text-[#B4432F]">Failed {r.attempts}× · retrying {at(r.at)}</span><span className="mt-0.5 block text-[11px] text-muted">{r.error.slice(0, 120)}</span></span>
                        : place.has(a.id) ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">Queued #{place.get(a.id)} · {parts.get(a.id)} part{(parts.get(a.id) ?? 0) > 1 ? "s" : ""}</span>
                        : a.syncError && !a.syncError.includes(THROTTLED) ? <span className="block max-w-72 whitespace-normal" title={a.syncError}><span className="pill bg-[#FDECE8] text-[#B4432F]">Sync error</span><span className="mt-0.5 block text-[11px] text-muted">{a.syncError.slice(0, 120)}</span></span>
                        : !a.enabled ? <span className="pill bg-[#EEF1EE] text-[#55625B]">Disabled</span>
                        : a.lastSyncAt ? <span className="pill bg-[#E3F7EC] text-[#0E8A50]">Live</span> : <span className="pill bg-[#EEF1EE] text-[#55625B]">Waiting</span>;
                      return (
                        <tr key={a.id} className={a.enabled ? "" : "opacity-60"}>
                          {bulk && <td><input type="checkbox" name="ids" value={a.id} form={`bulk-${c.id}`} aria-label={`Select ${a.name}`} className="accent-[#12B76A]" /></td>}
                          <td><div className="font-semibold">{a.name}</div><div className="text-xs text-muted">{a.externalId}</div></td>
                          <td className="text-[13px]">{a.currency}</td>
                          <td>
                            <form key={`${a.id}:${a.companyId ?? ""}`} action={assignAccountAction} className="flex gap-1">
                              <input type="hidden" name="accountId" value={a.id} />
                              <select name="companyId" defaultValue={a.companyId ?? ""} className="chip !w-48" disabled={!organise} aria-label="Company">
                                <option value="">Unassigned</option>
                                {companies.map((co) => <option key={co.id} value={co.id}>{co.name}</option>)}
                              </select>
                              {organise && <button className="text-[13px] font-semibold text-accent hover:underline">Save</button>}
                            </form>
                          </td>
                          <td className="text-xs">{status}</td>
                          <td className="text-[13px] text-muted">{a.lastSyncAt ? a.lastSyncAt.toISOString().replace("T", " ").slice(0, 16) : "never"}</td>
                          <td>
                            {edit && (
                              <div className="flex justify-end gap-3 text-[13px]">
                                {a.enabled && <form action={syncNowAction}><input type="hidden" name="accountId" value={a.id} /><button className="text-accent hover:underline">Sync now</button></form>}
                                {organise && <form action={toggleAccountAction}><input type="hidden" name="accountId" value={a.id} /><button className="text-muted hover:underline">{a.enabled ? "Disable" : "Enable"}</button></form>}
                                {organise && <form action={removeAccountsAction}><input type="hidden" name="accountId" value={a.id} /><ConfirmButton className="text-bad hover:underline" message={`Remove “${a.name}” from the dashboard? Its synced numbers here are deleted. Nothing changes on the ad platform.`}>Remove</ConfirmButton></form>}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {!c.accounts.length && <tr><td colSpan={7} className="text-muted">This login has no ad accounts.</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
