"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { testEnginesAction, type EngineTest } from "@/app/actions/sites";

/** Asks each connected AI engine a small question and shows what came back. */
export function TestEngines({ siteId }: { siteId: string }) {
  const [state, action, pending] = useActionState<EngineTest | null, FormData>(testEnginesAction, null);
  return (
    <form action={action} className="text-sm">
      <input type="hidden" name="siteId" value={siteId} />
      <button className="btn-ghost !py-1 text-xs" disabled={pending}>{pending ? "Testing engines…" : "Test engines"}</button>
      {state && (
        <ul className="mt-2 space-y-1 text-xs">
          {state.results.map((r) => <li key={r.engine}><span className={r.ok ? "text-good" : "text-bad"}>{r.ok ? "✓" : "✗"}</span> <b>{r.engine}</b> — <span className="break-words">{r.detail}</span></li>)}
        </ul>
      )}
    </form>
  );
}

/** Uploads a web server access log (plain or .gz) for the AI-bot report. */
export function BotLogUpload({ siteId }: { siteId: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(file: File) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/sites/${siteId}/bot-log`, { method: "POST", body: file });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Upload failed");
      setMsg({ ok: true, text: `${j.lines.toLocaleString()} lines read · ${j.matched.toLocaleString()} AI-bot page requests over ${j.days} day${j.days === 1 ? "" : "s"}.` });
      router.refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="text-sm">
      <label className="btn-ghost inline-flex cursor-pointer">
        {busy ? "Reading the log…" : "Upload access log (.log or .gz)"}
        <input type="file" className="hidden" accept=".log,.txt,.gz,text/plain,application/gzip" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ""; }} />
      </label>
      {msg && <p className={`mt-1 text-xs ${msg.ok ? "text-good" : "text-bad"}`}>{msg.text}</p>}
    </div>
  );
}
