import { updateProfileAction } from "@/app/actions/password";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { requireViewer } from "@/lib/tenancy";
import { ChangePasswordForm } from "./form";

export const metadata = { title: "My account" };

export default async function Account() {
  const v = await requireViewer();
  const user = await db.user.findUniqueOrThrow({ where: { id: v.id }, select: { email: true, name: true, locale: true, role: true, lastLoginAt: true } });
  const initial = (user.name || user.email).trim()[0]?.toUpperCase() ?? "?";
  const role = user.role === "ADMIN" ? "Admin" : user.role === "VIEWER" ? "Viewer" : "Client";
  return (
    <>
      <PageHeader title="My account" sub="Your own name, language and password" share={false} />
      <div className="grid max-w-5xl items-start gap-4 md:grid-cols-2">
        <form action={updateProfileAction} className="card space-y-3">
          <h2 className="font-semibold">Profile</h2>
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-gradient-to-br from-[#C6F36B] to-[#12B76A] text-lg font-bold text-forest">{initial}</span>
            <span><b className="block">{user.name || user.email}</b><span className="text-[13px] text-muted">{user.email} · {role}</span></span>
          </div>
          <div><label className="label" htmlFor="name">Name</label><input className="input" id="name" name="name" defaultValue={user.name} /></div>
          <fieldset><legend className="label">Language</legend>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-bg p-[3px] text-sm">
              {([["en", "English"], ["ar", "العربية"]] as const).map(([k, l]) => (
                <label key={k} className="cursor-pointer rounded-md px-2.5 py-1.5 text-center text-muted has-[:checked]:bg-panel has-[:checked]:font-semibold has-[:checked]:text-ink has-[:checked]:shadow-[0_1px_2px_rgba(0,0,0,.06)]">
                  <input type="radio" name="locale" value={k} defaultChecked={user.locale === k || (k === "en" && user.locale !== "ar")} className="sr-only" />{l}
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn">Save</button>
          {user.lastLoginAt && <p className="text-xs text-muted">Last sign-in {user.lastLoginAt.toISOString().replace("T", " ").slice(0, 16)} UTC</p>}
        </form>
        <div className="card">
          <h2 className="mb-3 font-semibold">Change password</h2>
          <ChangePasswordForm />
        </div>
      </div>
    </>
  );
}
