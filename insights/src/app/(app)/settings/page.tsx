import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shell";
import { WorkspaceSettings } from "@/components/workspace-settings";
import { db } from "@/lib/db";
import { canManageTeam, requireWorkspace } from "@/lib/tenancy";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const v = await requireWorkspace();
  if (!canManageTeam(v)) redirect("/overview");
  const c = await db.client.findUniqueOrThrow({ where: { id: v.clientId } });
  const [users, companies, accounts] = await Promise.all([
    db.user.count({ where: { clientId: c.id } }),
    db.company.count({ where: { clientId: c.id } }),
    db.adAccount.count({ where: { connection: { clientId: c.id } } }),
  ]);
  const links: [string, string, string, string, string, string][] = [
    ["Team", `${users} ${users === 1 ? "person" : "people"}. Add people, change roles, limit them to some companies.`, "/team", "Open team", "◎", "#E3F7EC"],
    ["Ad accounts", `${accounts} accounts in ${companies} ${companies === 1 ? "company" : "companies"}. Connect platforms and organise them.`, "/connections", "Open ad accounts", "⚡", "#FDF2DC"],
    ["API keys", "Let your CRM, WhatsApp provider or back-end send and read customer data.", "/settings/api", "Manage keys", "{ }", "#E4F1FC"],
    ["My account", "Your own name, language and password.", "/account", "Open account", "☺", "#EEF1EE"],
  ];
  return (
    <>
      <PageHeader title="Workspace settings" sub={`${c.name} · one workspace for all your brands`} share={false} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {links.map(([t, d, href, cta, icon, bg]) => (
          <a key={href} href={href} className="group rounded-[14px] border border-line bg-panel p-4 transition-colors hover:border-accent">
            <span className="mb-2 grid h-9 w-9 place-items-center rounded-lg text-sm font-bold text-forest" style={{ background: bg }}>{icon}</span>
            <b className="block">{t}</b>
            <span className="block text-[13px] text-muted">{d}</span>
            <span className="mt-2 block text-[13px] font-semibold text-accent group-hover:underline">{cta} →</span>
          </a>
        ))}
      </div>
      <section className="card max-w-3xl">
        <h2 className="mb-3 font-semibold">Workspace</h2>
        <WorkspaceSettings gildana={v.isGildana} c={{ id: c.id, name: c.name, reportingCurrency: c.reportingCurrency, campaignCurrency: c.campaignCurrency, timezone: c.timezone, logoUrl: c.logoUrl, defaultDays: c.defaultDays, isAgency: c.isAgency, active: c.active, requireApproval: c.requireApproval }} />
        <p className="mt-3 text-xs text-muted">API docs: <a className="text-accent underline" href="/api/v1/docs" target="_blank" rel="noreferrer">/api/v1/docs</a></p>
      </section>
    </>
  );
}
