import { db } from "@/lib/db";
import { money } from "@/lib/format";
import { canEdit, type Viewer } from "@/lib/tenancy";
import { BriefButtons } from "./brief-buttons";

const WORD = ["Nothing", "One thing", "Two things", "Three things"];
type Tag = { label: string; bg: string; fg: string; dot: string; cta: string };
const TAG: Record<string, Tag> = {
  pause: { label: "Waste", bg: "#FDECE8", fg: "#B4432F", dot: "#F0705A", cta: "Review change" },
  budget: { label: "Pacing", bg: "#E4F1FC", fg: "#1F6FB0", dot: "#3B9EEB", cta: "Adjust budget" },
  start: { label: "Opportunity", bg: "#E3F7EC", fg: "#0E8A50", dot: "#12B76A", cta: "Review change" },
  launch: { label: "New", bg: "#E3F7EC", fg: "#0E8A50", dot: "#12B76A", cta: "Review change" },
};
const FATIGUE: Tag = { label: "Creative fatigue", bg: "#FDF2DC", fg: "#9A6A0C", dot: "#F3B547", cta: "See creatives" };
const LEVEL: Record<string, string> = { CAMPAIGN: "campaign", ADSET: "ad set", AD: "ad" };

function hello(tz: string, ar: boolean) {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: tz }).format(new Date()));
  if (ar) return h < 12 ? "صباح الخير." : "مساء الخير.";
  return h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

/** One card's headline, in plain words. */
function headline(a: { kind: string; level: string; entityName: string; payload: unknown }, currency: string) {
  const p = (a.payload ?? {}) as { from?: number; to?: number; percent?: number };
  const what = `${LEVEL[a.level] ?? ""} “${a.entityName}”`;
  if (a.kind === "pause") return `Pause the ${what}`;
  if (a.kind === "start") return `Switch the ${what} back on`;
  if (a.kind === "budget" && p.to != null) return `${(p.percent ?? 0) >= 0 ? "Raise" : "Lower"} “${a.entityName}” to ${money(p.to, currency, 0)}/day`;
  return `Change the ${what}`;
}

/**
 * "Good morning. Three things need you today." — the Overview's top card from
 * the design: a greeting on the left and the top three open suggestions from
 * the audit and the rules on the right. With nothing open it says so.
 */
export async function MorningBrief({ v, clientId, timezone, currency, accountIds, ar = false }: {
  v: Viewer; clientId: string; timezone: string; currency: string; accountIds: string[]; ar?: boolean;
}) {
  const open = accountIds.length
    ? await db.action.findMany({ where: { clientId, accountId: { in: accountIds }, status: "proposed" }, orderBy: [{ priority: "desc" }, { createdAt: "desc" }], take: 3 })
    : [];
  const total = accountIds.length ? await db.action.count({ where: { clientId, accountId: { in: accountIds }, status: "proposed" } }) : 0;
  const n = Math.min(total, 3);
  const word = total > 3 ? `${total} things` : WORD[n];
  return (
    <section dir="ltr" className="grid items-stretch gap-[18px] rounded-[18px] border border-[#E7E4D6] bg-[linear-gradient(120deg,#FBF8EF,#F2F7EC)] p-[18px] ps-[22px] lg:grid-cols-[230px_1fr]">
      <div>
        <h2 className="serif text-[30px] leading-[1.05] tracking-[-0.01em] [&_em]:text-accent">
          {hello(timezone, ar)} <em>{word}</em> {total === 1 ? "needs" : "need"} you today.
        </h2>
        <p className="mt-2 text-[13px] leading-normal text-muted">
          {total ? `From the latest audit of ${accountIds.length} ad ${accountIds.length === 1 ? "account" : "accounts"}. Everything else looks on track.` : `The audit of ${accountIds.length} ad ${accountIds.length === 1 ? "account" : "accounts"} found nothing to change.`}
        </p>
        <span className="mt-2.5 block font-[family-name:var(--font-hand)] text-[20px] leading-tight text-accent">↳ {total > 3 ? "the rest are in your to-do list" : total ? "the rest can wait" : "enjoy the quiet"}</span>
      </div>
      {open.length > 0 ? (
        <div className="grid gap-3 md:grid-cols-3">
          {open.map((a) => {
            const tag = /fatigue|tired|frequency/i.test(a.reason) ? FATIGUE : TAG[a.kind] ?? TAG.start;
            return (
              <div key={a.id} className="flex min-w-0 flex-col rounded-[14px] border border-line bg-panel p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tag.bg, color: tag.fg }}>
                    <i className="h-[7px] w-[7px] rounded-full" style={{ background: tag.dot }} />{tag.label}
                  </span>
                  <span className="truncate text-[11px] text-[#9AA49E]">{a.source === "audit" ? "from today’s audit" : a.source.startsWith("rule") ? "from your rules" : "suggested"}</span>
                </div>
                <b className="mt-2.5 text-sm leading-snug">{headline(a, currency)}</b>
                {a.reason && <p className="mt-1 line-clamp-3 text-[12.5px] leading-[1.45] text-muted">{a.reason}</p>}
                <div className="mt-auto pt-3"><BriefButtons id={a.id} cta={tag.cta} canDismiss={canEdit(v)} /></div>
              </div>
            );
          })}
          {Array.from({ length: 3 - open.length }, (_, i) => (
            <div key={`e${i}`} className="hidden rounded-[14px] border border-dashed border-[#DCE3DA] md:grid place-items-center p-4 text-center text-[12.5px] text-muted">Nothing else needs you.</div>
          ))}
        </div>
      ) : (
        <div className="grid place-items-center rounded-[14px] border border-dashed border-[#DCE3DA] p-6 text-center text-[13px] text-muted">
          All clear. New suggestions show up here after the next audit.
        </div>
      )}
    </section>
  );
}
