"use client";

import { useActionState } from "react";
import { connectApiKeyAction, type KeyConnect } from "@/app/actions/api-key-connect";

export function ApiKeyConnect({ state, platform, label }: { state: string; platform: string; label: string }) {
  const [res, action, pending] = useActionState<KeyConnect | null, FormData>(connectApiKeyAction, null);
  return (
    <form action={action} className="card max-w-xl space-y-3 text-sm">
      <input type="hidden" name="state" value={state} />
      <input type="hidden" name="platform" value={platform} />
      <label className="block"><span className="mb-1 block text-xs text-muted">{label} API token</span><input className="input font-mono" name="key" type="password" autoComplete="off" required /></label>
      <p className="text-xs text-muted">The token is checked with {label}, stored encrypted and used only to read your campaigns and statistics (and to pause or change budgets when you apply a to-do).</p>
      <button className="btn" disabled={pending}>{pending ? "Checking…" : "Connect"}</button>
      {res && !res.ok && <p className="text-bad">{res.message}</p>}
    </form>
  );
}
