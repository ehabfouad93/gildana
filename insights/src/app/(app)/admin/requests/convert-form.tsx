"use client";

import { useActionState } from "react";
import Link from "next/link";
import { convertJoinRequestAction } from "@/app/actions/join";
import { CURRENCIES } from "@/lib/currencies";

/** Opens a workspace from a request: the client, its owner and an invitation to set a password. */
export function ConvertForm({ id, company, email, agency }: { id: string; company: string; email: string; agency: boolean }) {
  const [r, action, pending] = useActionState(convertJoinRequestAction, null);
  if (r?.ok) {
    return (
      <div className="space-y-2 rounded-lg bg-green-50 p-3 text-sm">
        <p className="text-good">{r.message}</p>
        {r.invite && <input className="input font-mono text-xs" readOnly value={r.invite} onFocus={(e) => e.currentTarget.select()} />}
        {r.clientId && <Link href={`/admin/clients/${r.clientId}`} className="btn-ghost !py-1 text-xs">Open the client →</Link>}
      </div>
    );
  }
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <div><label className="label" htmlFor="c-ws">Workspace name</label><input className="input" id="c-ws" name="workspace" defaultValue={company} required maxLength={160} /></div>
      <div><label className="label" htmlFor="c-email">Owner&apos;s login email</label><input className="input" id="c-email" name="email" type="email" defaultValue={email} required /></div>
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label" htmlFor="c-cur">Report currency</label>
          <select className="input" id="c-cur" name="currency" defaultValue="USD">{CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}</select></div>
        <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" name="isAgency" defaultChecked={agency} /> Agency</label>
      </div>
      {r && !r.ok && <p className="text-sm text-bad">{r.message}</p>}
      <button className="btn w-full justify-center" disabled={pending}>{pending ? "Opening…" : "Open workspace and invite"}</button>
    </form>
  );
}
