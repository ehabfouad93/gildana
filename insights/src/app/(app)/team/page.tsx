import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shell";
import { UserManager } from "@/components/user-manager";
import { db } from "@/lib/db";
import { teamPickers, toManagedUsers } from "@/lib/team";
import { CLIENT_ROLE_OPTIONS, canManageTeam, requireWorkspace } from "@/lib/tenancy";

export const metadata = { title: "Team" };

/** The workspace's own users: owners (and Gildana staff looking after the client) manage them here. */
export default async function TeamPage() {
  const v = await requireWorkspace();
  if (!canManageTeam(v)) redirect("/overview");
  const [users, pickers] = await Promise.all([
    db.user.findMany({ where: { clientId: v.clientId }, orderBy: [{ role: "asc" }, { email: "asc" }] }),
    teamPickers(v.clientId),
  ]);
  const tone: Record<string, string> = { OWNER: "bg-forest text-[#C6F36B]", CLIENT: "bg-[#E4F1FC] text-[#1F6FB0]", VIEWER: "bg-[#EEF1EE] text-[#55625B]" };
  return (
    <>
      <PageHeader title="Team" sub="Who can see and change what. Limit anyone to some companies." share={false} />
      <div className="grid items-start gap-4 lg:grid-cols-[1.75fr_1fr]">
        <section className="card">
          <h2 className="mb-2 font-semibold">{users.length} {users.length === 1 ? "person" : "people"}</h2>
          <UserManager users={toManagedUsers(users)} clientId={v.clientId} meId={v.id} roles={CLIENT_ROLE_OPTIONS} {...pickers} />
        </section>
        <section className="card">
          <h2 className="mb-3 font-semibold">Roles in plain words</h2>
          <ul className="grid gap-2.5 text-[14px]">
            {CLIENT_ROLE_OPTIONS.map((r) => (
              <li key={r.value} className="flex items-start gap-3"><span className={`pill shrink-0 ${tone[r.value] ?? "bg-bg"}`}>{r.label.replace(/ \(.*\)$/, "")}</span><span className="text-muted">{r.hint}</span></li>
            ))}
            <li className="flex items-start gap-3"><span className="pill shrink-0 bg-[#E3F7EC] text-[#0E8A50]">Gildana</span><span className="text-muted">Your account manager at Gildana, looking after the workspace with you.</span></li>
          </ul>
        </section>
      </div>
    </>
  );
}
