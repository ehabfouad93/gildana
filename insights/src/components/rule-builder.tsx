"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { previewAudienceAction, type Preview } from "@/app/actions/customer-audiences";
import type { Cond, Group } from "@/modules/audiences/rules";

type Opt = { value: string; label: string };
type Props = {
  initial: Group; companyId: string; projects: Opt[]; audiences: Opt[]; events: Opt[]; stages: Opt[];
  /** Name of the hidden input the rule JSON is written to. */
  name?: string; readOnly?: boolean;
};

const KINDS: Opt[] = [
  { value: "event", label: "Did something" }, { value: "visits", label: "Website visits" }, { value: "stage", label: "Funnel stage" },
  { value: "project", label: "Project interest" }, { value: "score", label: "Score" }, { value: "consent", label: "Consent" },
  { value: "contact", label: "Contact details" }, { value: "source", label: "Came from" }, { value: "seen", label: "First / last seen" },
  { value: "city", label: "City" }, { value: "budget", label: "Budget" }, { value: "audience", label: "Another audience" }, { value: "model", label: "Model probability" },
];

function blank(kind: string, x: Props): Cond {
  switch (kind) {
    case "event": return { kind: "event", type: x.events[0]?.value ?? "lead", days: 30 };
    case "visits": return { kind: "visits", op: ">=", count: 2, days: 7 };
    case "stage": return { kind: "stage", in: ["lead"] };
    case "project": return { kind: "project", projectId: x.projects[0]?.value ?? "" };
    case "score": return { kind: "score", score: "intent", op: ">=", value: 60 };
    case "consent": return { kind: "consent", purpose: "ads", status: "granted" };
    case "contact": return { kind: "contact", has: "any" };
    case "source": return { kind: "source", value: "meta" };
    case "seen": return { kind: "seen", field: "last", within: true, days: 30 };
    case "city": return { kind: "city", in: ["Cairo"] };
    case "budget": return { kind: "budget", op: ">=", value: 3_000_000 };
    case "model": return { kind: "model", target: "purchase", op: ">=", value: 30 };
    default: return { kind: "audience", audienceId: x.audiences[0]?.value ?? "" };
  }
}

const sel = "input !w-auto !py-1 text-xs";
const numIn = "input !w-20 !py-1 text-xs";

function S({ v, opts, on, ro }: { v: string; opts: Opt[]; on: (v: string) => void; ro?: boolean }) {
  return <select className={sel} value={v} disabled={ro} onChange={(e) => on(e.target.value)}>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}
function N({ v, on, min = 0, max, ro }: { v: number; on: (n: number) => void; min?: number; max?: number; ro?: boolean }) {
  return <input className={numIn} type="number" min={min} max={max} value={Number.isFinite(v) ? v : ""} disabled={ro} onChange={(e) => on(Number(e.target.value))} />;
}
function OP({ v, on, ro }: { v: string; on: (v: ">=" | "<=") => void; ro?: boolean }) {
  return <S ro={ro} v={v} opts={[{ value: ">=", label: "at least" }, { value: "<=", label: "at most" }]} on={(o) => on(o as ">=" | "<=")} />;
}
function NOT({ v, on, yes, no, ro }: { v?: boolean; on: (b: boolean) => void; yes: string; no: string; ro?: boolean }) {
  return <S ro={ro} v={v ? "1" : "0"} opts={[{ value: "0", label: yes }, { value: "1", label: no }]} on={(o) => on(o === "1")} />;
}

function CondRow({ c, set, x }: { c: Cond; set: (c: Cond) => void; x: Props }) {
  switch (c.kind) {
    case "event": {
      const when = c.days ? "days" : c.from || c.to ? "range" : "ever";
      return (
        <>
          <NOT ro={x.readOnly} v={c.not} on={(not) => set({ ...c, not })} yes="did" no="never did" />
          <S ro={x.readOnly} v={c.type} opts={x.events} on={(type) => set({ ...c, type })} />
          {!c.not && <><OP ro={x.readOnly} v={c.op ?? ">="} on={(op) => set({ ...c, op })} /><N ro={x.readOnly} v={c.count ?? 1} min={1} on={(count) => set({ ...c, count })} /><span>times</span></>}
          <S ro={x.readOnly} v={c.projectId ?? ""} opts={[{ value: "", label: "any project" }, ...x.projects]} on={(p) => set({ ...c, projectId: p || undefined })} />
          <S ro={x.readOnly} v={when} opts={[{ value: "days", label: "in the last" }, { value: "range", label: "between" }, { value: "ever", label: "ever" }]}
            on={(w) => set({ ...c, days: w === "days" ? 30 : undefined, from: w === "range" ? new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10) : undefined, to: w === "range" ? new Date().toISOString().slice(0, 10) : undefined })} />
          {when === "days" && <><N ro={x.readOnly} v={c.days!} min={1} on={(days) => set({ ...c, days })} /><span>days</span></>}
          {when === "range" && <><input type="date" className={sel} value={c.from ?? ""} disabled={x.readOnly} onChange={(e) => set({ ...c, from: e.target.value })} /><span>and</span><input type="date" className={sel} value={c.to ?? ""} disabled={x.readOnly} onChange={(e) => set({ ...c, to: e.target.value })} /></>}
        </>
      );
    }
    case "visits": return <><OP ro={x.readOnly} v={c.op} on={(op) => set({ ...c, op })} /><N ro={x.readOnly} v={c.count} on={(count) => set({ ...c, count })} /><span>visits in the last</span><N ro={x.readOnly} v={c.days} min={1} on={(days) => set({ ...c, days })} /><span>days</span></>;
    case "stage": return <><NOT ro={x.readOnly} v={c.not} on={(not) => set({ ...c, not })} yes="is" no="is not" /><S ro={x.readOnly} v={c.in[0]} opts={x.stages} on={(s) => set({ ...c, in: [s] } as Cond)} /></>;
    case "project": return <><NOT ro={x.readOnly} v={c.not} on={(not) => set({ ...c, not })} yes="interested in" no="not interested in" /><S ro={x.readOnly} v={c.projectId} opts={x.projects.length ? x.projects : [{ value: "", label: "add projects first" }]} on={(projectId) => set({ ...c, projectId })} /></>;
    case "score": return <><S ro={x.readOnly} v={c.score} opts={[{ value: "intent", label: "Purchase intent" }, { value: "value", label: "Value" }, { value: "identity", label: "Identity confidence" }, { value: "probability", label: "Next-step probability %" }]} on={(score) => set({ ...c, score: score as never })} /><OP ro={x.readOnly} v={c.op} on={(op) => set({ ...c, op })} /><N ro={x.readOnly} v={c.value} max={100} on={(value) => set({ ...c, value })} /></>;
    case "consent": return <><S ro={x.readOnly} v={c.purpose} opts={["ads", "marketing", "analytics", "whatsapp"].map((p) => ({ value: p, label: p }))} on={(purpose) => set({ ...c, purpose: purpose as never })} /><S ro={x.readOnly} v={c.status} opts={[{ value: "granted", label: "granted" }, { value: "denied", label: "denied" }]} on={(status) => set({ ...c, status: status as never })} /></>;
    case "contact": return <S ro={x.readOnly} v={c.has} opts={[{ value: "any", label: "has a phone or email" }, { value: "phone", label: "has a phone" }, { value: "email", label: "has an email" }]} on={(has) => set({ ...c, has: has as never })} />;
    case "source": return <><NOT ro={x.readOnly} v={c.not} on={(not) => set({ ...c, not })} yes="from" no="not from" /><input className={sel} value={c.value} disabled={x.readOnly} onChange={(e) => set({ ...c, value: e.target.value })} placeholder="meta, tiktok, website, revenect…" /></>;
    case "seen": return <><S ro={x.readOnly} v={c.field} opts={[{ value: "first", label: "first seen" }, { value: "last", label: "last seen" }]} on={(field) => set({ ...c, field: field as never })} /><S ro={x.readOnly} v={c.within ? "1" : "0"} opts={[{ value: "1", label: "within" }, { value: "0", label: "more than" }]} on={(w) => set({ ...c, within: w === "1" })} /><N ro={x.readOnly} v={c.days} min={1} on={(days) => set({ ...c, days })} /><span>days ago</span></>;
    case "city": return <input className={sel} value={c.in.join(", ")} disabled={x.readOnly} onChange={(e) => set({ ...c, in: e.target.value.split(",").map((s) => s.trim()).filter(Boolean).length ? e.target.value.split(",").map((s) => s.trim()).filter(Boolean) : [""] })} placeholder="Cairo, Giza" />;
    case "budget": return <><OP ro={x.readOnly} v={c.op} on={(op) => set({ ...c, op })} /><input className="input !w-32 !py-1 text-xs" type="number" value={c.value} disabled={x.readOnly} onChange={(e) => set({ ...c, value: Number(e.target.value) })} /></>;
    case "model": return <><span>chance to</span><S ro={x.readOnly} v={c.target} opts={[{ value: "purchase", label: "buy" }, { value: "reservation", label: "reserve" }, { value: "meeting_booked", label: "book a meeting" }, { value: "meeting_attended", label: "attend the meeting" }, { value: "qualified", label: "be qualified" }]} on={(target) => set({ ...c, target: target as never })} /><OP ro={x.readOnly} v={c.op} on={(op) => set({ ...c, op })} /><N ro={x.readOnly} v={c.value} max={100} on={(value) => set({ ...c, value })} /><span>%</span></>;
    case "audience": return <><NOT ro={x.readOnly} v={c.not} on={(not) => set({ ...c, not })} yes="in" no="not in" /><S ro={x.readOnly} v={c.audienceId} opts={x.audiences.length ? x.audiences : [{ value: "", label: "no other audiences" }]} on={(audienceId) => set({ ...c, audienceId })} /></>;
  }
}

function GroupBox({ g, set, x, depth, remove }: { g: Group; set: (g: Group) => void; x: Props; depth: number; remove?: () => void }) {
  const upd = (i: number, item: Group | Cond) => set({ ...g, items: g.items.map((it, j) => (j === i ? item : it)) });
  const del = (i: number) => set({ ...g, items: g.items.filter((_, j) => j !== i) });
  return (
    <div className={`space-y-2 rounded-lg border p-2 ${g.not ? "border-rose-300 bg-rose-50/40" : "border-line"} ${depth ? "" : "bg-panel"}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {depth > 0 && <select className={sel} value={g.not ? "1" : "0"} disabled={x.readOnly} onChange={(e) => set({ ...g, not: e.target.value === "1" })}><option value="0">Match</option><option value="1">Exclude people matching</option></select>}
        <select className={sel} value={g.op} disabled={x.readOnly} onChange={(e) => set({ ...g, op: e.target.value as "and" | "or" })}><option value="and">ALL of these</option><option value="or">ANY of these</option></select>
        {remove && !x.readOnly && <button type="button" className="ms-auto text-bad hover:underline" onClick={remove}>Remove group</button>}
      </div>
      {g.items.map((it, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
          {i > 0 && <span className="w-8 font-semibold text-muted">{g.op.toUpperCase()}</span>}
          {"items" in it ? (
            <div className="min-w-0 flex-1"><GroupBox g={it} set={(n) => upd(i, n)} x={x} depth={depth + 1} remove={() => del(i)} /></div>
          ) : (
            <>
              <select className={sel} value={it.kind} disabled={x.readOnly} onChange={(e) => upd(i, blank(e.target.value, x))}>{KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>
              <CondRow c={it} set={(c) => upd(i, c)} x={x} />
              {!x.readOnly && g.items.length > 1 && <button type="button" className="text-bad" title="Remove" onClick={() => del(i)}>✕</button>}
            </>
          )}
        </div>
      ))}
      {!x.readOnly && (
        <div className="flex gap-3 text-xs">
          <button type="button" className="text-accent hover:underline" onClick={() => set({ ...g, items: [...g.items, blank("event", x)] })}>+ Condition</button>
          {depth < 3 && <button type="button" className="text-accent hover:underline" onClick={() => set({ ...g, items: [...g.items, { op: "or", items: [blank("event", x)] }] })}>+ Group</button>}
        </div>
      )}
    </div>
  );
}

/** Audience rule editor with a live size preview. Writes the rule as JSON into a hidden input. */
export function RuleBuilder(p: Props) {
  const [rule, setRule] = useState<Group>(p.initial);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => start(async () => setPreview(await previewAudienceAction(JSON.stringify(rule), p.companyId))), 500);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [rule, p.companyId]);
  return (
    <div className="space-y-3">
      <input type="hidden" name={p.name ?? "rule"} value={JSON.stringify(rule)} />
      <GroupBox g={rule} set={setRule} x={p} depth={0} />
      <div className="rounded-lg bg-bg p-3 text-sm" aria-live="polite">
        {pending && !preview ? "Counting…" : preview?.ok ? (
          <>
            <span className="font-semibold">{preview.size!.toLocaleString()}</span> people match now{pending ? " (updating…)" : ""}.
            {!!preview.sample?.length && <span className="text-muted"> e.g. {preview.sample.map((s, i) => <span key={s.id}>{i ? ", " : ""}<Link className="hover:underline" href={`/customers/${s.id}`} target="_blank">{s.name || "unnamed"}</Link></span>)}</span>}
          </>
        ) : <span className="text-bad">{preview?.error ?? ""}</span>}
      </div>
    </div>
  );
}
