import { delta, type Derived } from "@/lib/metrics";
import { money, num } from "@/lib/format";

/** The "In plain words" banner from the design: a kicker, one serif headline, a few dotted lines and an optional handwritten note. */
export function Story({ kick, title, lines, note, actions }: {
  kick: string; title: React.ReactNode; lines: { tone: "good" | "bad" | "info"; text: React.ReactNode }[]; note?: { text: string; by: string };
  /** Buttons under the lines. */
  actions?: React.ReactNode;
}) {
  const dot = { good: "#12B76A", bad: "#F0705A", info: "#3B9EEB" };
  return (
    <section dir="ltr" className="story grid items-center gap-4 md:grid-cols-[1fr_auto]">
      <div>
        <span className="kick">{kick}</span>
        <h2 className="serif mt-0.5 text-[28px] leading-[1.1] text-forest [&_em]:text-accent">{title}</h2>
        {lines.length > 0 && (
          <ul className="mt-2.5 grid gap-1.5">
            {lines.map((l, i) => (
              <li key={i} className="flex items-baseline gap-2.5 text-[13.5px] text-side-ink">
                <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: dot[l.tone] }} />{l.text}
              </li>
            ))}
          </ul>
        )}
        {actions && <div className="mt-3.5 flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {note && <div className="note max-w-xs justify-self-end">“{note.text}”<small>{note.by}</small></div>}
    </section>
  );
}

type Split = { name: string; m: Derived };

/** Builds the Overview's plain-words summary from the real totals. Says nothing it cannot back with the numbers. */
export function overviewStory(cur: Derived, prev: Derived, byPlatform: Split[], currency: string) {
  const lines: { tone: "good" | "bad" | "info"; text: string }[] = [];
  const useLeads = cur.leads > 0;
  const cost = useLeads ? cur.cpl : cur.cpa;
  const costPrev = useLeads ? prev.cpl : prev.cpa;
  const unit = useLeads ? "lead" : "conversion";
  const d = delta(cost, costPrev);
  let title: React.ReactNode;
  let note: { text: string; by: string } | undefined;

  if (cost != null && d != null && Math.abs(d) >= 1) {
    const better = d < 0;
    title = <>Each {unit} cost {money(cost, currency, 0)}, <em>{Math.abs(d).toFixed(0)}% {better ? "less" : "more"}</em> than the period before.</>;
    note = better ? { text: "Good stretch. Keep the cheap winners funded.", by: "your Gildana analyst" } : { text: "Costs went up. Start with the biggest spender below.", by: "your Gildana analyst" };
  } else if (cost != null) {
    title = <>Each {unit} cost {money(cost, currency, 0)} in this period.</>;
  } else {
    title = <>You spent {money(cur.spend, currency, 0)} in this period.</>;
  }

  const results = useLeads ? cur.leads : cur.conversions;
  const resultsPrev = useLeads ? prev.leads : prev.conversions;
  const rd = delta(results, resultsPrev);
  if (results > 0) lines.push({ tone: rd != null && rd < 0 ? "bad" : "good", text: `${num(results)} ${unit}s from ${money(cur.spend, currency, 0)} of ads${rd != null ? ` (${rd > 0 ? "+" : ""}${rd.toFixed(0)}% vs before)` : ""}.` });

  const total = byPlatform.reduce((s, p) => s + p.m.spend, 0);
  const top = [...byPlatform].sort((a, b) => b.m.spend - a.m.spend)[0];
  if (top && total > 0 && byPlatform.length > 1) lines.push({ tone: "info", text: `${top.name} took ${Math.round((top.m.spend / total) * 100)}% of the spend.` });

  const key = useLeads ? "cpl" : "cpa";
  const min = useLeads ? 5 : 3;
  const ranked = byPlatform.filter((p) => p.m[key] != null && (useLeads ? p.m.leads : p.m.conversions) >= min).sort((a, b) => (a.m[key] as number) - (b.m[key] as number));
  if (ranked.length > 1) lines.push({ tone: "good", text: `Cheapest ${unit}s: ${ranked[0].name} at ${money(ranked[0].m[key] as number, currency, 0)}.` });

  return { kick: "In plain words", title, lines, note };
}
