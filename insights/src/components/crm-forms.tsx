"use client";

import { useActionState, useState } from "react";
import { addCrmAction, importCsvAction, type CrmResult, type ImportResult } from "@/app/actions/customer-audiences";
import { parseCsv } from "@/modules/crm/csv";

/** Adds a CRM connection and shows its webhook URL and secret once. */
export function AddCrmForm({ companies, origin, mustPick }: { companies: { id: string; name: string }[]; origin: string; mustPick: boolean }) {
  const [state, action, pending] = useActionState<CrmResult | null, FormData>(addCrmAction, null);
  return (
    <form action={action} className="space-y-3 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-48 flex-1"><span className="mb-1 block text-xs text-muted">Name</span><input className="input" name="name" placeholder="Revenect" required /></label>
        <label><span className="mb-1 block text-xs text-muted">CRM</span><select className="input" name="kind"><option value="revenect">Revenect</option><option value="webhook">Other CRM (webhook)</option></select></label>
        <label><span className="mb-1 block text-xs text-muted">Company</span><select className="input" name="companyId">{!mustPick && <option value="">All companies</option>}{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <button className="btn" disabled={pending}>{pending ? "Adding…" : "Add"}</button>
      </div>
      {state && <p className={state.ok ? "text-good" : "text-bad"}>{state.message}</p>}
      {state?.secret && (
        <div className="space-y-1 break-all rounded-lg bg-bg p-3 font-mono text-xs">
          <div>URL: <span className="select-all">{origin}{state.url}</span></div>
          <div>Secret: <span className="select-all">{state.secret}</span></div>
          <div className="font-sans text-muted">Send JSON with POST. Authenticate with <code>X-Gildana-Signature: sha256=&lt;HMAC-SHA256 of the body with the secret&gt;</code>, or <code>Authorization: Bearer &lt;secret&gt;</code>, or add <code>?token=&lt;secret&gt;</code> to the URL if your CRM can only set a URL.</div>
        </div>
      )}
    </form>
  );
}

const FIELDS: [string, string, RegExp][] = [
  ["crmId", "CRM ID", /^(lead_?id|contact_?id|customer_?id|crm_?id|id)$/i], ["phone", "Phone", /phone|mobile|tel|whats/i], ["email", "Email", /mail/i], ["name", "Name", /^(full_?)?name$/i],
  ["stage", "Stage / status", /stage|status/i], ["occurredAt", "Date", /date|created|updated|time/i], ["project", "Project", /project/i], ["budget", "Budget", /budget/i],
  ["value", "Deal value", /value|amount|price/i], ["currency", "Currency", /currency/i], ["agent", "Sales agent", /agent|owner|assigned/i], ["lostReason", "Lost reason", /reason/i],
];

/** CSV import: the browser reads the file for the preview and column mapping; one submit imports it. */
export function ImportForm({ companies, mustPick }: { companies: { id: string; name: string }[]; mustPick: boolean }) {
  const [state, action, pending] = useActionState<ImportResult | null, FormData>(importCsvAction, null);
  const [cols, setCols] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [count, setCount] = useState(0);
  const guess = (re: RegExp) => cols.find((c) => re.test(c)) ?? "";
  return (
    <form action={action} className="space-y-3 text-sm">
      <input type="hidden" name="op" value="import" />
      <div className="flex flex-wrap items-end gap-3">
        <label><span className="mb-1 block text-xs text-muted">CSV file (UTF-8; from Excel: Save as → CSV UTF-8)</span>
          <input className="input" type="file" name="file" accept=".csv,text/csv" required onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const all = parseCsv(await f.text());
            setCount(all.length); setRows(all.slice(0, 5)); setCols(all[0] ? Object.keys(all[0]) : []);
          }} />
        </label>
        <label><span className="mb-1 block text-xs text-muted">Company</span><select className="input" name="companyId">{!mustPick && <option value="">All companies</option>}{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      {cols.length > 0 && (
        <>
          <p className="text-muted">{count.toLocaleString()} rows. Match the columns (we guessed from the names):</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {FIELDS.map(([k, label, re]) => (
              <label key={`${k}-${cols.join()}`}><span className="mb-1 block text-xs text-muted">{label}</span>
                <select className="input !py-1 text-xs" name={`f_${k}`} defaultValue={guess(re)}><option value="">—</option>{cols.map((c) => <option key={c} value={c}>{c}</option>)}</select>
              </label>
            ))}
          </div>
          <div className="overflow-x-auto"><table className="tbl text-xs"><thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c}>{r[c]}</td>)}</tr>)}</tbody></table></div>
          <button className="btn" disabled={pending}>{pending ? "Importing…" : `Import ${count.toLocaleString()} rows`}</button>
        </>
      )}
      {state && <p className={state.ok ? "text-good" : "text-bad"}>{state.message}</p>}
    </form>
  );
}
