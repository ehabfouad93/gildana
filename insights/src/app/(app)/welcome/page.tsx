import Link from "next/link";
import { redirect } from "next/navigation";
import { homePath } from "@/lib/modules";
import { assignAccountAction, createCompanyAction } from "@/app/actions/accounts";
import { finishOnboardingAction } from "@/app/actions/saas";
import { ShareAccess } from "@/components/share-access";
import { db } from "@/lib/db";
import type { SP } from "@/lib/page";
import { PLATFORMS, PLATFORM_META } from "@/lib/platforms";
import { shareInfo } from "@/lib/share-info";
import { canEdit, requireWorkspace } from "@/lib/tenancy";
import { demoEnabled, liveConnector } from "@/platforms";

export const metadata = { title: "Get started" };
export const dynamic = "force-dynamic";

/** Three steps from a new workspace to live numbers: companies → connect → put accounts in companies. */
export default async function Welcome({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireWorkspace();
  // Setting up the workspace is for users who can see all of it.
  if (!canEdit(v) || v.access || v.modules.length) redirect(homePath(v.modules));
  const edit = canEdit(v);
  const [client, companies, accounts, claims] = await Promise.all([
    db.client.findUniqueOrThrow({ where: { id: v.clientId } }),
    db.company.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" } }),
    db.adAccount.findMany({ where: { connection: { clientId: v.clientId } }, orderBy: { name: "asc" } }),
    db.accountClaim.findMany({ where: { clientId: v.clientId, status: "pending" } }),
  ]);
  const unassigned = accounts.filter((a) => !a.companyId);
  const assigned = accounts.filter((a) => a.companyId);
  const share = shareInfo();
  const step = !companies.length ? 1 : !accounts.length && !claims.length ? 2 : unassigned.length ? 3 : 4;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="pb-2 pt-2 text-center">
        <div className="kick">Welcome to Signalytics{v.name ? `, ${v.name.split(" ")[0]}` : ""}</div>
        <h1 className="serif mt-1 text-[40px] leading-[1.05] text-forest">Three quick steps, then your <em className="text-accent">first insight</em>.</h1>
        <p className="mt-2 text-[15px] text-muted">Let&apos;s get {client.name} live. You never need API keys: just log in to the ad platforms you use.</p>
      </div>
      {typeof sp.error === "string" && <div className="card border-red-200 bg-red-50 text-sm text-bad">Connection failed: {sp.error}</div>}

      <Step n={1} title={client.isAgency ? "Add the brands you manage" : "Your company"} done={companies.length > 0} active={step === 1}>
        {companies.length > 0 && <><p className="-mt-2 mb-2 text-[13px] text-muted">Done: {companies.map((c) => c.name).join(", ")}</p><ul className="mb-3 flex flex-wrap gap-2">{companies.map((c) => <li key={c.id} className="pill bg-forest !px-3 !py-1 text-white">{c.name}</li>)}</ul></>}
        {edit && (client.isAgency || !companies.length) && (
          <form action={createCompanyAction} className="flex flex-wrap gap-2">
            <input className="input flex-1" name="name" placeholder={client.isAgency ? "Brand name" : "Company name"} required />
            <input className="input flex-1" name="website" placeholder="https://website (optional)" />
            <button className="btn">Add</button>
          </form>
        )}
      </Step>

      <Step n={2} title="Connect your ad accounts" done={accounts.length > 0} active={step === 2}>
        <p className="mb-3 text-sm text-muted">Click a platform, log in, and tick the ad accounts to include. You can connect several logins per platform.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PLATFORMS.map((p) => {
            const live = !!liveConnector(p);
            const n = accounts.filter((a) => a.platform === p).length;
            const m = PLATFORM_META[p];
            const tile = <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-[12px] font-bold text-white" style={{ background: m.color }}>{({ META: "M", GOOGLE: "G", TIKTOK: "T", LINKEDIN: "in", SNAPCHAT: "S", DV360: "DV", STACKADAPT: "SA" } as Record<string, string>)[p]}</span>;
            if (!live && !demoEnabled()) return <span key={p} className="flex items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-sm text-muted opacity-70">{tile}<span><b className="block text-ink">{m.label}</b>Coming soon</span></span>;
            return (
              <a key={p} href={`/api/oauth/${m.slug}/start?next=/welcome${live ? "" : "&demo=1"}`} className="flex items-center gap-2.5 rounded-xl border border-line bg-panel px-3 py-2 text-sm hover:border-accent">
                {tile}
                <span className="min-w-0"><b className="block truncate">{m.label}</b><span className={n ? "text-[#0E8A50]" : "text-muted"}>{n ? `✓ ${n} account${n === 1 ? "" : "s"}` : `Log in${live ? "" : " (demo)"}`}</span></span>
              </a>
            );
          })}
        </div>
        {share.length > 0 && companies.length > 0 && (
          <details className="mt-4 rounded-lg border border-line p-3">
            <summary className="cursor-pointer text-sm font-semibold text-accent">Prefer not to log in? Share access with Gildana instead →</summary>
            <div className="mt-3"><ShareAccess platforms={share} companies={companies.map((c) => ({ id: c.id, name: c.name }))} /></div>
          </details>
        )}
        {claims.length > 0 && <p className="mt-3 text-sm text-amber-700">{claims.length} shared account{claims.length > 1 ? "s" : ""} waiting for Gildana — they&apos;ll appear automatically.</p>}
      </Step>

      <Step n={3} title="Put ad accounts in companies (optional)" done={accounts.length > 0 && !unassigned.length} active={step === 3}>
        {unassigned.length ? (
          <table className="tbl">
            <tbody>
              {unassigned.map((a) => (
                <tr key={a.id}>
                  <td><div className="font-medium">{a.name}</div><div className="text-xs text-muted">{PLATFORM_META[a.platform].label} · {a.externalId}</div></td>
                  <td>
                    <form key={`${a.id}:${a.companyId ?? ""}`} action={assignAccountAction} className="flex justify-end gap-1">
                      <input type="hidden" name="accountId" value={a.id} />
                      <select name="companyId" className="input !w-52 !py-1" defaultValue={companies.length === 1 ? companies[0].id : ""} required>
                        <option value="" disabled>Choose company…</option>
                        {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      <button className="btn !py-1">Add</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="text-sm text-muted">{assigned.length ? `${assigned.length} ad accounts are loading their last 90 days.` : "Connect an account first."}</p>}
        <p className="mt-2 text-xs text-muted">Every connected account is already syncing; accounts without a company show as “Unassigned” in reports. You can change this any time under Ad accounts.</p>
      </Step>

      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <div className="note">“First numbers land in about 5 minutes. Grab a coffee.”<small>your Gildana analyst</small></div>
        <Link href="/connections" className="text-sm text-muted hover:text-ink">Manage ad accounts →</Link>
        <form action={finishOnboardingAction}><button className="btn" disabled={!accounts.length && !claims.length}>{accounts.length || claims.length ? "Go to my dashboard" : "Connect an account to continue"}</button></form>
      </div>
    </div>
  );
}

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children: React.ReactNode }) {
  return (
    <section className={`card flex gap-4 ${active ? "ring-2 ring-accent/30" : ""}`}>
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl text-[15px] font-bold ${done ? "bg-[#12B76A] text-white" : active ? "bg-forest text-[#C6F36B]" : "bg-bg text-muted"}`}>{done ? "✓" : n}</span>
      <div className="min-w-0 flex-1">
        <h2 className="mb-3 mt-2 font-semibold leading-none">{title}</h2>
        {children}
      </div>
    </section>
  );
}
