import Link from "next/link";
import { createClientAction, openWorkspaceAction } from "@/app/actions/admin";
import { AdminBadge, AdminNav } from "@/components/admin-nav";
import { StatCard } from "@/components/bits";
import { PageHeader } from "@/components/shell";
import { CURRENCIES } from "@/lib/currencies";
import { db } from "@/lib/db";
import { lastNDays, toDate } from "@/lib/dates";
import { convert, fxTable } from "@/lib/fx";
import { money } from "@/lib/format";
import { requireGildana } from "@/lib/tenancy";

export const metadata = { title: "Clients" };

export default async function ClientsPage() {
  const v = await requireGildana();
  const r = lastNDays(30);
  // Account managers see only the clients assigned to them.
  const mine = v.isAdmin ? {} : { id: { in: v.clientIds } };
  const [clients, spendRows, fx, staff] = await Promise.all([
    db.client.findMany({ where: mine, orderBy: { name: "asc" }, include: { _count: { select: { companies: true, users: true } }, connections: { select: { platform: true, status: true, _count: { select: { accounts: true } } } } } }),
    db.$queryRaw<{ clientId: string; currency: string; spend: number }[]>`
      SELECT c."clientId", a.currency, SUM(s.spend)::float AS spend
      FROM "StatDaily" s JOIN "AdAccount" a ON a.id = s."accountId" JOIN "AdConnection" c ON c.id = a."connectionId"
      WHERE s.level = 'ACCOUNT' AND s.date BETWEEN ${toDate(r.from)} AND ${toDate(r.to)} AND a."companyId" IS NOT NULL AND a.enabled
      GROUP BY 1, 2`,
    fxTable(),
    db.user.findMany({ where: { role: "STAFF", active: true }, select: { name: true, email: true, clientIds: true } }),
  ]);
  const managerOf = (id: string) => staff.filter((s) => s.clientIds.includes(id)).map((s) => s.name || s.email.split("@")[0]).join(", ");
  const spend = new Map<string, number>();
  for (const s of spendRows) {
    const target = clients.find((c) => c.id === s.clientId)?.reportingCurrency ?? "USD";
    spend.set(s.clientId, (spend.get(s.clientId) ?? 0) + convert(s.spend, s.currency, target, fx));
  }

  const accountsOf = (c: (typeof clients)[number]) => c.connections.reduce((n, x) => n + x._count.accounts, 0);
  const expiredOf = (c: (typeof clients)[number]) => c.connections.filter((x) => x.status !== "active").length;
  const totalAccounts = clients.reduce((n, c) => n + accountsOf(c), 0);
  const expiredTotal = clients.reduce((n, c) => n + expiredOf(c), 0);
  const pendingClaims = v.isAdmin ? await db.accountClaim.count({ where: { status: "pending" } }) : 0;
  const curSet = [...new Set(clients.map((c) => c.reportingCurrency))];
  const spendSum = curSet.length === 1 ? clients.reduce((n, c) => n + (spend.get(c.id) ?? 0), 0) : null;
  const TILE = [["#E3F7EC", "#0E8A50"], ["#E4F1FC", "#1F6FB0"], ["#FDF2DC", "#9A6A0C"], ["#FDECE8", "#B4432F"]];

  return (
    <>
      <PageHeader title="Clients" badges={<AdminBadge />} sub="Every workspace you look after, with spend in their own reporting currency" share={false}>
        <a className="btn" href="#new-client">+ New client</a>
      </PageHeader>
      <AdminNav active="/admin/clients" admin={v.isAdmin} />
      {!clients.length && !v.isAdmin && <div className="card mb-4 text-sm text-muted">No clients are assigned to you yet. Ask a Gildana admin to assign some in Admin → Gildana team, or add a new client below.</div>}
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard label="Clients" value={clients.length} sub={`${clients.filter((c) => c.active).length} active · ${clients.filter((c) => c.isAgency).length} agencies`} />
        <StatCard label="Ad accounts" value={totalAccounts} sub={`across ${clients.reduce((n, c) => n + c._count.companies, 0)} companies`} />
        <StatCard label="Spend · 30 d" value={spendSum == null ? "—" : money(spendSum, curSet[0], 0)} sub={spendSum == null ? "mixed currencies: see each client" : "all clients"} />
        <StatCard label="Needs you" value={expiredTotal + pendingClaims} tone={expiredTotal + pendingClaims ? "warn" : "flat"} pill={expiredTotal + pendingClaims ? "action" : undefined} sub={`${expiredTotal} login${expiredTotal === 1 ? "" : "s"} · ${pendingClaims} access`} />
      </div>
      <section className="card mb-4 overflow-x-auto">
        <table className="tbl">
          <thead><tr><th>Client</th><th>Account manager</th><th className="num">Companies</th><th className="num">Ad accounts</th><th className="num">Users</th><th className="num">Spend (30 d)</th><th>Health</th><th /></tr></thead>
          <tbody>
            {clients.map((c, i) => {
              const ex = expiredOf(c), n = accountsOf(c);
              const [bg, fg] = TILE[i % TILE.length];
              return (
                <tr key={c.id} className={c.active ? "" : "opacity-50"}>
                  <td>
                    <div className="flex items-center gap-2.5">
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-bold" style={{ background: bg, color: fg }}>{c.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("")}</span>
                      <span><Link href={`/admin/clients/${c.id}`} className="font-semibold hover:underline">{c.name}</Link><span className="block text-xs text-muted">{c.isAgency ? "Agency" : "Brand"} · {c._count.companies} compan{c._count.companies === 1 ? "y" : "ies"}{c.active ? "" : " · paused"}</span></span>
                    </div>
                  </td>
                  <td className="text-[13px]">{managerOf(c.id) || <span className="text-muted">—</span>}</td>
                  <td className="num">{c._count.companies}</td>
                  <td className="num">{n}</td>
                  <td className="num">{c._count.users}</td>
                  <td className="num font-semibold">{money(spend.get(c.id) ?? 0, c.reportingCurrency, 0)}</td>
                  <td>{ex ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">{ex} login{ex === 1 ? "" : "s"} expired</span> : !n ? <span className="pill bg-[#E4F1FC] text-[#1F6FB0]">Waiting for access</span> : <span className="pill bg-[#E3F7EC] text-[#0E8A50]">Healthy</span>}</td>
                  <td><form action={openWorkspaceAction} className="text-end"><input type="hidden" name="clientId" value={c.id} /><button className="text-[13px] font-semibold text-accent hover:underline">Open dashboard</button></form></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <form id="new-client" action={createClientAction} className="card scroll-mt-6">
        <h2 className="mb-3 font-semibold">New client</h2>
        <div className="grid items-end gap-3 md:grid-cols-[2fr_1fr_1fr_auto]">
          <div><label className="label">New client name</label><input className="input" name="name" required placeholder="e.g. Marina Towers" /></div>
          <div><label className="label">Reporting currency</label><select className="input" name="currency" defaultValue="USD">{CURRENCIES.map((x) => <option key={x.code} value={x.code}>{x.code} — {x.name}</option>)}</select></div>
          <div><label className="label">Time zone</label><input className="input" name="timezone" defaultValue="Africa/Cairo" /></div>
          <div className="flex items-center gap-3 pb-1">
            <label className="flex items-center gap-1 text-sm"><input type="checkbox" name="isAgency" className="accent-[#12B76A]" /> Agency</label>
            <button className="btn">Create</button>
          </div>
        </div>
      </form>
    </>
  );
}
