"use client";

import { useRef, useState, useTransition } from "react";
import { addSuggestionAction, askDataAction, type Suggestion, type Turn } from "@/app/actions/ask";
import { Markdown } from "@/components/markdown";

const PERIODS: [string, string][] = [["7", "Last 7 days"], ["14", "Last 14 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]];

/** Chat about the workspace's own numbers. Each question is answered from a data pack built on the server for this user. */
export function AskChat({ companies, examples, defaultDays, initial = "" }: { companies: { id: string; name: string }[]; examples: string[]; defaultDays: string; initial?: string }) {
  const [turns, setTurns] = useState<(Turn & { by?: string; error?: boolean; suggestions?: Suggestion[] })[]>([]);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [q, setQ] = useState(initial);
  const [days, setDays] = useState(defaultDays);
  const [company, setCompany] = useState("");
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);

  const ask = (text: string) => {
    const question = text.trim();
    if (!question || pending) return;
    const history = turns.filter((t) => !t.error).map(({ role, text }) => ({ role, text }));
    setTurns((t) => [...t, { role: "user", text: question }]);
    setQ("");
    start(async () => {
      const r = await askDataAction(question, history, { days, company });
      setTurns((t) => [...t, { role: "assistant", text: r.text, by: r.by, error: !r.ok, suggestions: r.suggestions }]);
      setTimeout(() => end.current?.scrollIntoView({ behavior: "smooth" }), 50);
    });
  };

  const spark = <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 fill-[#12B76A]" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /></svg>;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Answering about</span>
        <select className="chip" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Period">{PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {companies.length > 1 && (
          <select className="chip" value={company} onChange={(e) => setCompany(e.target.value)} aria-label="Company"><option value="">All companies</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        )}
        <span className="text-xs text-muted">compared with the period before</span>
        {turns.length > 0 && <button type="button" className="btn-ghost ms-auto !py-1 text-xs" onClick={() => setTurns([])}>New conversation</button>}
      </div>

      {!turns.length && (
        <div className="story mb-4">
          <span className="kick">Ask in plain words</span>
          <h2 className="serif mt-0.5 text-[28px] leading-[1.1] text-forest">What would you like to <em className="text-accent">know</em> today?</h2>
          <p className="mt-2 text-[14.5px] text-muted">In English or Arabic. The answer comes only from your own numbers for the chosen period, with links to the evidence.</p>
        </div>
      )}

      <div className="space-y-4">
        {turns.map((t, i) => t.role === "user" ? (
          <div key={i} className="ms-auto w-fit max-w-[85%] rounded-2xl rounded-ee-md bg-forest px-4 py-2.5 text-[15px] font-medium text-white" dir="auto">{t.text}</div>
        ) : (
          <div key={i} className={`card max-w-[88%] text-[14.5px] leading-relaxed [&_h1]:serif [&_h2]:serif [&_h3]:serif [&_h1]:text-[26px] [&_h2]:text-[24px] [&_h3]:text-[21px] [&_h1]:text-forest [&_h2]:text-forest [&_h3]:text-forest [&_strong]:font-semibold ${t.error ? "border-red-200 text-bad" : ""}`} dir="auto">
            <Markdown text={t.text} />
            {!!t.suggestions?.length && (
              <div className="mt-3 space-y-2 rounded-xl bg-bg p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted">Suggested to-dos</div>
                {t.suggestions.map((sg, k) => {
                  const key = `${i}:${k}`;
                  return (
                    <div key={key} className="flex items-start justify-between gap-3">
                      <div><div className="font-medium">{sg.title}</div><div className="text-xs text-muted">{sg.detail}{sg.href && <> · <a className="text-accent underline" href={sg.href}>evidence</a></>}</div></div>
                      <button type="button" className={added.has(key) ? "btn-ghost !py-1 text-xs" : "btn !py-1 text-xs"} disabled={added.has(key)} onClick={async () => { if ((await addSuggestionAction(sg)).ok) setAdded((s) => new Set(s).add(key)); }}>{added.has(key) ? "Added ✓" : "Add to to-do"}</button>
                    </div>
                  );
                })}
              </div>
            )}
            {t.by && <div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="pill bg-bg text-muted">Written by {t.by} from your data</span><span className="pill bg-bg text-muted">Check important numbers on the report pages</span></div>}
          </div>
        ))}
        {pending && <div className="card max-w-[88%] text-sm text-muted"><span className="inline-flex items-center gap-2">{spark} Reading your numbers…</span></div>}
        <div ref={end} />
      </div>

      <form className="sticky bottom-3 mt-5 flex items-center gap-3 rounded-2xl border-[1.5px] border-accent bg-panel py-2 pe-2 ps-4 shadow-[0_12px_30px_-18px_rgba(18,183,106,.55)]" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        {spark}
        <input className="min-w-0 flex-1 bg-transparent py-2 text-[15px] outline-none placeholder:text-muted" dir="auto" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask anything about your ads, leads or websites…" maxLength={1000} autoFocus aria-label="Your question" />
        <button className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-forest text-[#C6F36B] disabled:opacity-40" disabled={pending || !q.trim()} aria-label="Ask">{pending ? "…" : <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>}</button>
      </form>
      {!turns.length && (
        <div className="mt-3 flex flex-wrap gap-2">{examples.map((e) => <button key={e} type="button" dir="auto" className="chip cursor-pointer hover:bg-bg" onClick={() => ask(e)}>{e}</button>)}</div>
      )}
    </div>
  );
}
