"use client";

import { useActionState } from "react";
import { createProgrammaticAction, type CreateResult } from "@/app/actions/programmatic";

type Opt = { id: string; name: string };
export function ProgrammaticForm({ accounts, audiences, creatives }: { accounts: (Opt & { currency: string })[]; audiences: (Opt & { accountId: string })[]; creatives: (Opt & { accountId: string; creativeId: string })[] }) {
  const [res, action, pending] = useActionState<CreateResult | null, FormData>(createProgrammaticAction, null);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <form action={action} className="card max-w-3xl space-y-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className="mb-1 block text-xs text-muted">Advertiser (DV360)</span><select className="input" name="accountId">{accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {a.currency}</option>)}</select></label>
        <label><span className="mb-1 block text-xs text-muted">Name</span><input className="input" name="name" required placeholder="Porto Sokhna — programmatic awareness" /></label>
        <label><span className="mb-1 block text-xs text-muted">Goal</span><select className="input" name="goal"><option value="awareness">Awareness</option><option value="traffic">Website traffic</option><option value="conversions">Conversions</option></select></label>
        <label><span className="mb-1 block text-xs text-muted">Total budget</span><input className="input" name="budget" type="number" min="1" step="1" required /></label>
        <label><span className="mb-1 block text-xs text-muted">Start</span><input className="input" name="start" type="date" min={today} required /></label>
        <label><span className="mb-1 block text-xs text-muted">End</span><input className="input" name="end" type="date" min={today} required /></label>
        <label><span className="mb-1 block text-xs text-muted">CPM bid</span><input className="input" name="cpm" type="number" min="0.1" step="0.1" defaultValue="2" required /></label>
        <label><span className="mb-1 block text-xs text-muted">Audience (synced to DV360)</span><select className="input" name="include"><option value="">None — targeting set in DV360</option>{audiences.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        <label><span className="mb-1 block text-xs text-muted">Exclude</span><select className="input" name="exclude"><option value="">None</option>{audiences.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
      </div>
      <fieldset><legend className="mb-1 text-xs text-muted">Creatives (approved in the library, from this advertiser)</legend>
        <div className="flex flex-wrap gap-3">{creatives.map((c) => <label key={c.id} className="flex items-center gap-1"><input type="checkbox" name="creative" value={c.creativeId} /> {c.name}</label>)}{!creatives.length && <span className="text-xs text-muted">No approved DV360 creatives yet (Creatives → Creative library).</span>}</div>
      </fieldset>
      <p className="text-xs text-muted">Created so nothing can spend: the campaign paused, the insertion order and line item as drafts. Review targeting in DV360 and switch them on there.</p>
      <button className="btn" disabled={pending}>{pending ? "Creating…" : "Create (paused)"}</button>
      {res && <p className={res.ok ? "text-good" : "text-bad"}>{res.message}</p>}
    </form>
  );
}
