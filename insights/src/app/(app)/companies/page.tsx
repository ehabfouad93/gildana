import { createCompanyAction, deleteCompanyAction, setBudgetAction, updateCompanyAction } from "@/app/actions/accounts";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { PLATFORM_META } from "@/lib/platforms";
import { accessWhere, canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";

export const metadata = { title: "Companies" };

export default async function Companies() {
  const v = await requireModule("companies");
  const edit = canEdit(v);
  // Users limited to some companies can edit those, but not add or remove companies.
  const organise = edit && !v.access;
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [client, companies] = await Promise.all([
    db.client.findUniqueOrThrow({ where: { id: v.clientId } }),
    db.company.findMany({
      where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" },
      include: { accounts: { where: accessWhere(v.access), select: { platform: true } }, budgets: { where: { month, platform: null } }, sites: { select: { name: true } } },
    }),
  ]);
  const dests = await db.leadDestination.findMany({ where: { clientId: v.clientId, enabled: true }, select: { companyId: true } });
  const syncs = (id: string) => dests.filter((d) => d.companyId === id || d.companyId == null).length;
  const TILE = [["#E3F7EC", "#0E8A50"], ["#E4F1FC", "#1F6FB0"], ["#FDF2DC", "#9A6A0C"], ["#E6F6F4", "#0E9384"]];

  return (
    <>
      <PageHeader title="Companies" sub={client.isAgency ? "Each brand you manage. Ad accounts and websites belong to a company, so every page can filter by it." : "Your brands. Ad accounts and websites belong to a company, so every page can filter by it."} share={false}>
        {canFeature(v, "companies.leads_sync") && <a className="btn-ghost" href="/leads-sync">Leads sync</a>}
      </PageHeader>
      <div className={`grid items-start gap-4 ${organise ? "lg:grid-cols-[1.75fr_1fr]" : ""}`}>
        <div className="space-y-3">
          {companies.map((c, i) => {
            const counts = c.accounts.reduce<Record<string, number>>((m, a) => ((m[a.platform] = (m[a.platform] ?? 0) + 1), m), {});
            const ini = c.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
            const [bg, fg] = TILE[i % TILE.length];
            const ls = syncs(c.id);
            return (
              <section key={c.id} className="card">
                <div className="flex flex-wrap items-start gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-sm font-bold" style={{ background: bg, color: fg }}>{ini}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div><b className="text-[16px]">{c.name}</b><div className="text-[13px] text-muted">{c.industry || "No industry set"}{c.website ? <> · <a className="hover:underline" href={c.website} target="_blank" rel="noreferrer">{c.website.replace(/^https?:\/\//, "")}</a></> : null}</div></div>
                      <a href={`/overview?company=${c.id}`} className="text-sm font-semibold text-accent hover:underline">View dashboard →</a>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {Object.entries(counts).map(([p, n]) => { const m = PLATFORM_META[p as keyof typeof PLATFORM_META]; return <span key={p} className="chip !py-0.5 text-xs"><i className="h-2 w-2 rounded-full" style={{ background: m.color }} />{m.label}{n > 1 ? ` · ${n}` : ""}</span>; })}
                      {!c.accounts.length && <span className="text-xs text-muted">No ad accounts assigned yet.</span>}
                    </div>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-line pt-3 text-[13px] text-muted">
                  <span>Websites: <b className="text-ink">{c.sites.length ? c.sites.map((x) => x.name).join(", ") : "none"}</b></span>
                  <span>Ad accounts: <b className="text-ink">{c.accounts.length}</b></span>
                  <span>Budget this month: <b className="text-ink">{c.budgets[0] ? `${Number(c.budgets[0].amount).toLocaleString("en-US")} ${client.reportingCurrency}` : "not set"}</b></span>
                  <span>Leads sync: <b className="text-ink">{ls ? `${ls} destination${ls === 1 ? "" : "s"}` : "off"}</b></span>
                </div>
                {edit && (
                  <details className="mt-2 text-sm">
                    <summary className="cursor-pointer text-[13px] font-medium text-accent">Edit</summary>
                    <form action={updateCompanyAction} className="mt-2 grid gap-2 md:grid-cols-[2fr_2fr_1fr_auto]">
                      <input type="hidden" name="id" value={c.id} />
                      <input className="input" name="name" defaultValue={c.name} required aria-label="Name" />
                      <input className="input" name="website" defaultValue={c.website} placeholder="https://" aria-label="Website" />
                      <input className="input" name="industry" defaultValue={c.industry} placeholder="Industry" aria-label="Industry" />
                      <button className="btn-ghost">Save</button>
                    </form>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <form action={setBudgetAction} className="flex items-center gap-1">
                        <input type="hidden" name="companyId" value={c.id} />
                        <span className="text-muted">Budget this month ({client.reportingCurrency})</span>
                        <input className="input !w-28 !py-1" name="amount" type="number" min="0" step="1" defaultValue={c.budgets[0] ? Number(c.budgets[0].amount) : ""} />
                        <button className="btn-ghost !py-1">Set</button>
                      </form>
                      {organise && <form action={deleteCompanyAction} className="ms-auto"><input type="hidden" name="id" value={c.id} /><button className="text-bad hover:underline">Delete company</button></form>}
                    </div>
                  </details>
                )}
              </section>
            );
          })}
          {!companies.length && <div className="card text-sm text-muted">No companies yet.</div>}
        </div>
        {organise && (
          <form action={createCompanyAction} className="card space-y-3">
            <h2 className="font-semibold">Add a company</h2>
            <div><label className="label">Name</label><input className="input" name="name" placeholder="New company name" required /></div>
            <div><label className="label">Website</label><input className="input" name="website" placeholder="https://" /></div>
            <div><label className="label">Industry</label><input className="input" name="industry" placeholder="e.g. Real estate" /></div>
            <button className="btn">Add company</button>
            <p className="text-xs text-muted">Ad accounts not in a company show as Unassigned in reports until you put them in one (Connections).</p>
          </form>
        )}
      </div>
    </>
  );
}
