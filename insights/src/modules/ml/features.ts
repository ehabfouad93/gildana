/**
 * Model inputs — pure, unit-tested. Everything is computed at a snapshot time
 * from events strictly before it, so training never sees the future.
 */

export type PersonHistory = {
  events: { type: string; at: Date }[];
  visits: Date[];
  firstSeenAt: Date;
  leadPlatform: string | null;
  hasPhone: boolean;
  hasEmail: boolean;
  /** Stated budget divided by the cheapest price of their projects (null when unknown). */
  budgetRatio: number | null;
};

export const TARGETS = [
  { key: "qualified", label: "Qualified by sales", from: ["lead"], horizon: 30 },
  { key: "meeting_booked", label: "Books a meeting", from: ["qualified"], horizon: 30 },
  { key: "meeting_attended", label: "Attends the meeting", from: ["meeting_booked"], horizon: 30 },
  { key: "reservation", label: "Reserves", from: ["meeting_attended"], horizon: 45 },
  { key: "purchase", label: "Buys", from: ["lead", "qualified", "meeting_booked", "meeting_attended", "reservation"], horizon: 90 },
] as const;
export type TargetKey = (typeof TARGETS)[number]["key"];

/** Stage order and the events that prove each stage. */
export const RANK = ["lead", "qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"] as const;
const PROVES: Record<string, string[]> = {
  lead: ["lead", "crm_lead", "identify", "form_submit", "whatsapp_in"], qualified: ["qualified"], meeting_booked: ["meeting_booked", "meeting_booking"],
  meeting_attended: ["meeting_attended"], reservation: ["reservation"], purchase: ["purchase"],
};

export function firstReached(events: { type: string; at: Date }[]): Partial<Record<(typeof RANK)[number], Date>> {
  const out: Partial<Record<(typeof RANK)[number], Date>> = {};
  for (const s of RANK) {
    const t = events.filter((e) => PROVES[s].includes(e.type)).map((e) => +e.at);
    if (t.length) out[s] = new Date(Math.min(...t));
  }
  return out;
}

/** The furthest stage reached before `at` (index in RANK), or −1. */
export function stageAt(events: { type: string; at: Date }[], at: Date): number {
  const r = firstReached(events.filter((e) => +e.at < +at));
  let best = -1;
  RANK.forEach((s, i) => { if (r[s]) best = i; });
  return best;
}

type F = { key: string; label: (v: number) => string; get: (h: PersonHistory, at: Date) => number };
const DAY = 86_400_000;
const count = (h: PersonHistory, at: Date, types: string[], days: number) => h.events.filter((e) => types.includes(e.type) && +e.at < +at && +e.at >= +at - days * DAY).length;
const times = (n: number) => (n === 1 ? "once" : `${n}×`);

export const FEATURES: F[] = [
  { key: "days_known", label: (v) => `Known for ${Math.round(v)} days`, get: (h, at) => Math.max(0, (+at - +h.firstSeenAt) / DAY) },
  { key: "stage_rank", label: (v) => `Got as far as: ${({ lead: "lead", qualified: "qualified", meeting_booked: "meeting booked", meeting_attended: "meeting attended", reservation: "reservation", purchase: "purchase" } as Record<string, string>)[RANK[v] ?? ""] ?? "visitor"}`, get: (h, at) => stageAt(h.events, at) },
  { key: "days_in_stage", label: (v) => `${Math.round(v)} days at this stage`, get: (h, at) => { const s = stageAt(h.events, at); const r = firstReached(h.events.filter((e) => +e.at < +at)); const t = s >= 0 ? r[RANK[s]] : null; return t ? (+at - +t) / DAY : 0; } },
  { key: "payment_plan_7d", label: (v) => `Viewed the payment plan ${times(v)} this week`, get: (h, at) => count(h, at, ["payment_plan_view"], 7) },
  { key: "payment_plan_30d", label: (v) => `Viewed the payment plan ${times(v)} this month`, get: (h, at) => count(h, at, ["payment_plan_view"], 30) },
  { key: "price_30d", label: (v) => `Looked at prices ${times(v)}`, get: (h, at) => count(h, at, ["price_view"], 30) },
  { key: "unit_30d", label: (v) => `Looked at units ${times(v)}`, get: (h, at) => count(h, at, ["unit_view"], 30) },
  { key: "project_30d", label: (v) => `Viewed project pages ${times(v)}`, get: (h, at) => count(h, at, ["project_view"], 30) },
  { key: "brochure_30d", label: (v) => `Downloaded the brochure ${times(v)}`, get: (h, at) => count(h, at, ["brochure_download"], 30) },
  { key: "video_30d", label: (v) => `Watched videos ${times(v)}`, get: (h, at) => count(h, at, ["video_play", "video_complete"], 30) },
  { key: "wa_click_30d", label: (v) => `Clicked WhatsApp ${times(v)}`, get: (h, at) => count(h, at, ["whatsapp_click"], 30) },
  { key: "call_click_30d", label: (v) => `Clicked to call ${times(v)}`, get: (h, at) => count(h, at, ["call_click"], 30) },
  { key: "visits_7d", label: (v) => `${v} website visit${v === 1 ? "" : "s"} this week`, get: (h, at) => h.visits.filter((d) => +d < +at && +d >= +at - 7 * DAY).length },
  { key: "visits_30d", label: (v) => `${v} website visit${v === 1 ? "" : "s"} this month`, get: (h, at) => h.visits.filter((d) => +d < +at && +d >= +at - 30 * DAY).length },
  { key: "wa_in_30d", label: (v) => `Sent ${v} WhatsApp message${v === 1 ? "" : "s"}`, get: (h, at) => count(h, at, ["whatsapp_in"], 30) },
  { key: "wa_pricing_30d", label: () => "Asked about prices on WhatsApp", get: (h, at) => count(h, at, ["whatsapp_pricing"], 30) },
  { key: "wa_visit_30d", label: () => "Asked for a visit on WhatsApp", get: (h, at) => count(h, at, ["whatsapp_meeting_request"], 30) },
  {
    key: "wa_first_reply_min", label: (v) => (v < 0 ? "No WhatsApp reply yet" : `First WhatsApp reply after ${Math.round(v)} min`),
    get: (h, at) => {
      const msgs = h.events.filter((e) => (e.type === "whatsapp_in" || e.type === "whatsapp_out") && +e.at < +at).sort((a, b) => +a.at - +b.at);
      const first = msgs.findIndex((m) => m.type === "whatsapp_in");
      const reply = first >= 0 ? msgs.slice(first).find((m) => m.type === "whatsapp_out") : undefined;
      return first >= 0 && reply ? (+reply.at - +msgs[first].at) / 60_000 : -1;
    },
  },
  { key: "no_shows", label: (v) => `Missed ${v} meeting${v === 1 ? "" : "s"}`, get: (h, at) => count(h, at, ["meeting_no_show"], 3650) },
  { key: "lost_before", label: () => "Was marked lost before", get: (h, at) => count(h, at, ["lost"], 3650) },
  { key: "lead_meta", label: (v) => (v ? "Came from a Meta lead form" : "Not a Meta lead"), get: (h) => (h.leadPlatform === "META" ? 1 : 0) },
  { key: "lead_tiktok", label: (v) => (v ? "Came from a TikTok lead form" : "Not a TikTok lead"), get: (h) => (h.leadPlatform === "TIKTOK" ? 1 : 0) },
  { key: "lead_other", label: (v) => (v ? "Came from another ad platform's lead form" : "No other platform lead"), get: (h) => (h.leadPlatform && h.leadPlatform !== "META" && h.leadPlatform !== "TIKTOK" ? 1 : 0) },
  { key: "has_email", label: (v) => (v ? "Gave an email" : "No email"), get: (h) => (h.hasEmail ? 1 : 0) },
  { key: "budget_ratio", label: (v) => (v < 0 ? "No budget known" : v >= 1 ? "Budget covers the project's prices" : "Budget below the project's prices"), get: (h) => h.budgetRatio ?? -1 },
];

export const featureVector = (h: PersonHistory, at: Date) => FEATURES.map((f) => f.get(h, at));

/**
 * Training rows for one target: snapshots when a person entered a qualifying stage and
 * again 7, 14 and 30 days later if they hadn't moved on yet; label = reached the target
 * within the horizon. Only snapshots whose horizon has fully passed are used.
 */
export function examples(h: PersonHistory, target: (typeof TARGETS)[number], now: Date): { at: Date; x: number[]; y: number }[] {
  const reached = firstReached(h.events);
  const done = reached[target.key as (typeof RANK)[number]];
  const out: { at: Date; x: number[]; y: number }[] = [];
  const starts = (target.from as readonly string[]).map((s) => reached[s as (typeof RANK)[number]]).filter((d): d is Date => !!d);
  if (!starts.length) return out;
  const start = new Date(Math.min(...starts.map(Number)));
  for (const offset of [0, 7, 14, 30]) {
    const at = new Date(+start + offset * DAY + 1); // just after the stage event, so it counts as "before"
    if (done && +done <= +at) break; // already reached: later snapshots would be trivial
    if (+at + target.horizon * DAY > +now) break; // outcome not known yet
    if (target.key !== "purchase" && stageAt(h.events, at) !== RANK.indexOf(target.from[0] as (typeof RANK)[number])) break; // moved past or out
    out.push({ at, x: featureVector(h, at), y: done && +done - +at <= target.horizon * DAY ? 1 : 0 });
  }
  return out;
}

/** Whether a person at stage `stage` is scored for `target` now. */
export const scoresFor = (stage: string) => TARGETS.filter((t) => (t.from as readonly string[]).includes(stage));
