/**
 * Next-step prediction from the workspace's own history — pure, unit-tested.
 *
 * For each funnel stage, how many people who reached it went on to the next
 * stage within `horizon` days — overall and for people who showed a signal in
 * the 14 days before (payment plan viewed twice, asked about prices on
 * WhatsApp…). A cell needs at least MIN_PEOPLE people; otherwise it says
 * "not enough data" rather than guessing. Nothing here is a black box: every
 * prediction carries the counts it came from.
 */

export const LADDER = ["lead", "qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"] as const;
export type Step = (typeof LADDER)[number];
export const NEXT: Record<string, Step | undefined> = { lead: "qualified", qualified: "meeting_booked", meeting_booked: "meeting_attended", meeting_attended: "reservation", reservation: "purchase" };
export const MIN_PEOPLE = 30;
export const SIGNAL_DAYS = 14;

/** Event types that prove a stage was reached. */
export const STAGE_EVENTS: Record<Step, string[]> = {
  lead: ["lead", "crm_lead", "identify", "form_submit", "whatsapp_in"], qualified: ["qualified"], meeting_booked: ["meeting_booked", "meeting_booking"],
  meeting_attended: ["meeting_attended"], reservation: ["reservation"], purchase: ["purchase"],
};

export const SIGNALS: { key: string; label: string; test: (counts: Record<string, number>) => boolean }[] = [
  { key: "any", label: "all", test: () => true },
  { key: "payment_plan_2x", label: "viewed the payment plan twice or more", test: (c) => (c.payment_plan_view ?? 0) >= 2 },
  { key: "pricing", label: "looked at prices or asked about them", test: (c) => (c.price_view ?? 0) + (c.payment_plan_view ?? 0) + (c.whatsapp_pricing ?? 0) > 0 },
  { key: "visit_request", label: "asked for a visit", test: (c) => (c.whatsapp_meeting_request ?? 0) + (c.meeting_booking ?? 0) > 0 },
  { key: "engaged_web", label: "came back to the website", test: (c) => (c.visit ?? 0) >= 2 },
  { key: "no_show", label: "missed a meeting", test: (c) => (c.meeting_no_show ?? 0) > 0 },
];

export type History = { events: { type: string; at: Date }[] };
export type Cell = { stage: Step; signal: string; n: number; k: number; rate: number; low: number; medianDays: number | null };

const DAY = 86_400_000;

/** When each ladder stage was first reached. */
export function stageTimes(h: History): Partial<Record<Step, Date>> {
  const out: Partial<Record<Step, Date>> = {};
  for (const s of LADDER) {
    const t = h.events.filter((e) => STAGE_EVENTS[s].includes(e.type)).map((e) => +e.at);
    if (t.length) out[s] = new Date(Math.min(...t));
  }
  return out;
}

export function signalCounts(events: { type: string; at: Date }[], until: Date, days = SIGNAL_DAYS): Record<string, number> {
  const from = until.getTime() - days * DAY;
  const c: Record<string, number> = {};
  for (const e of events) if (+e.at > from && +e.at <= until.getTime()) c[e.type] = (c[e.type] ?? 0) + 1;
  return c;
}

/** Wilson score interval lower bound (95%). */
export function wilsonLow(k: number, n: number, z = 1.96): number {
  if (!n) return 0;
  const p = k / n, d = 1 + (z * z) / n;
  return Math.max(0, (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d);
}

const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** Learns the transition table. Only stage entries at least `horizon` days old count (their outcome is known). */
export function train(people: History[], now: Date, horizon = 30): Cell[] {
  const acc = new Map<string, { n: number; k: number; days: number[] }>();
  for (const h of people) {
    const times = stageTimes(h);
    for (const s of LADDER) {
      const next = NEXT[s], t = times[s];
      if (!next || !t || +t + horizon * DAY > now.getTime()) continue;
      // Reaching any later stage counts as moving on (a direct jump to reservation passes the meeting).
      const later = LADDER.slice(LADDER.indexOf(next)).map((x) => times[x]).filter((x): x is Date => !!x && +x >= +t);
      const reachedAt = later.length ? Math.min(...later.map(Number)) : null;
      const reached = reachedAt != null && reachedAt - +t <= horizon * DAY;
      const counts = signalCounts(h.events, t);
      for (const sig of SIGNALS) {
        if (!sig.test(counts)) continue;
        const key = `${s}|${sig.key}`;
        const a = acc.get(key) ?? { n: 0, k: 0, days: [] };
        a.n++;
        if (reached) { a.k++; a.days.push(Math.round((reachedAt! - +t) / DAY)); }
        acc.set(key, a);
      }
    }
  }
  return [...acc.entries()].map(([key, a]) => {
    const [stage, signal] = key.split("|") as [Step, string];
    return { stage, signal, n: a.n, k: a.k, rate: a.n ? a.k / a.n : 0, low: wilsonLow(a.k, a.n), medianDays: median(a.days) };
  }).sort((x, y) => LADDER.indexOf(x.stage) - LADDER.indexOf(y.stage) || y.n - x.n);
}

export const STAGE_WORD: Record<string, string> = { lead: "leads", qualified: "qualified leads", meeting_booked: "people with a meeting booked", meeting_attended: "people who attended a meeting", reservation: "people who reserved" };
export const NEXT_WORD: Record<string, string> = { qualified: "were qualified", meeting_booked: "booked a meeting", meeting_attended: "attended the meeting", reservation: "reserved", purchase: "bought" };

const ACTION: Record<string, Record<string, string>> = {
  lead: { pricing: "Send the payment plans and offer a call today", payment_plan_2x: "Call now with payment-plan options — they keep coming back to it", visit_request: "Book the visit they asked for", any: "Call within 24 hours; retarget with the project's features" },
  qualified: { any: "Offer a site visit with two time slots", pricing: "Send a tailored payment plan with a visit invitation" },
  meeting_booked: { any: "Remind 24 hours before; keep them out of lead-gen ads", no_show: "Re-book: call and send a new slot" },
  meeting_attended: { any: "Follow up within 48 hours with matching units and the payment plan" },
  reservation: { any: "Move to contract; exclude from acquisition ads" },
};

export type Prediction = { next: Step; probability: number; days: number | null; signal: string; evidence: string; n: number; action: string } | { next: Step | null; probability: null; reason: string; action: string };

/** The best-supported cell for someone at `stage` showing these signals now. */
export function predict(cells: Cell[], stage: string, counts: Record<string, number>): Prediction {
  const next = NEXT[stage];
  const action = ACTION[stage]?.any ?? (stage === "purchase" || stage === "owner" ? "Invite to the referral programme" : stage === "cold" ? "Re-engage with a new offer or project" : stage === "engaged" || stage === "visitor" ? "Retarget with unit types and invite them to leave their details" : "");
  if (!next) return { next: null, probability: null, reason: "No next step to predict from this stage.", action };
  const fit = SIGNALS.filter((s) => s.test(counts)).map((s) => cells.find((c) => c.stage === stage && c.signal === s.key)).filter((c): c is Cell => !!c && c.n >= MIN_PEOPLE);
  if (!fit.length) {
    const base = cells.find((c) => c.stage === stage && c.signal === "any");
    return { next, probability: null, reason: `Not enough history yet (${base?.n ?? 0} ${STAGE_WORD[stage] ?? stage} with a known outcome; ${MIN_PEOPLE} needed).`, action };
  }
  // The most specific signal wins over the baseline when it's at least as well supported.
  const best = fit.reduce((a, b) => (b.signal !== "any" && b.low >= a.low * 0.9 && (a.signal === "any" || b.low > a.low) ? b : a));
  const sig = SIGNALS.find((s) => s.key === best.signal)!;
  return {
    next, probability: best.rate, days: best.medianDays, signal: best.signal, n: best.n,
    evidence: `${Math.round(best.rate * 100)}% of ${best.n} ${STAGE_WORD[stage] ?? stage}${best.signal === "any" ? "" : ` who ${sig.label}`} ${NEXT_WORD[next]} within 30 days${best.medianDays != null ? ` (typically after ${best.medianDays} days)` : ""}.`,
    action: ACTION[stage]?.[best.signal] ?? action,
  };
}
