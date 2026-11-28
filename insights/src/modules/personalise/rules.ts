/**
 * Personalisation rules — pure, unit-tested: what message stage a creative
 * serves, and the next best action for each person.
 */

export const MESSAGE_STAGES = ["awareness", "features", "units", "pricing", "visit", "reengage", "owner"] as const;
export type MessageStage = (typeof MESSAGE_STAGES)[number];
export const MESSAGE_LABEL: Record<MessageStage, string> = {
  awareness: "Awareness — project video", features: "Project features", units: "Unit types", pricing: "Payment plans", visit: "Visit / consultation", reengage: "Re-engagement offer", owner: "Owners — referral / upsell",
};

/** Which message a creative carries, from its copy, format and the funnel stage of the ad set it ran in. */
export function guessStage(a: { headline: string; body: string; name: string; format: string; adSetStage?: string }): MessageStage {
  const t = `${a.headline} ${a.body} ${a.name}`.toLowerCase();
  if (/(payment plan|instal+ment|down ?payment|years? to pay|\d+% down|تقسيط|مقدم|سنوات|خطة سداد|نظام سداد)/i.test(t)) return "pricing";
  if (/(book (a|your) visit|site visit|visit (us|the)|schedule|consultation|احجز|زيارة|معاينة|موعد)/i.test(t)) return "visit";
  if (/(bedroom|\bbed\b|apartment|villa|townhouse|duplex|chalet|unit|studio|sqm|m²|شقة|فيلا|شاليه|دوبلكس|غرف|متر)/i.test(t)) return "units";
  if (a.adSetStage === "retention" || /(refer|owner|homeowner|عملاء|ملاك|رشح)/i.test(t)) return "owner";
  if (a.adSetStage === "reengagement" && /(offer|limited|last chance|عرض|لفترة محدودة)/i.test(t)) return "reengage";
  if (a.adSetStage === "retargeting" || a.adSetStage === "reengagement") return "features";
  return a.format === "video" || a.adSetStage === "prospecting" ? "awareness" : "features";
}

export const languageOf = (t: string) => (/[؀-ۿ]/.test(t) ? "ar" : t.trim() ? "en" : "");

// ───────── next best action ─────────

export const ACTIONS = {
  call_now: { label: "Sales call now", channel: "sales" },
  whatsapp_reply: { label: "Reply on WhatsApp", channel: "whatsapp" },
  rebook: { label: "Re-book the missed visit", channel: "sales" },
  remind_meeting: { label: "Remind before the meeting", channel: "whatsapp" },
  after_visit: { label: "Follow up after the visit", channel: "sales" },
  contract: { label: "Move the reservation to contract", channel: "sales" },
  referral: { label: "Referral / upsell offer", channel: "ads" },
  ads: { label: "Ads with the right message", channel: "ads" },
  wait: { label: "Wait — contacted recently", channel: "none" },
  leave: { label: "Leave alone", channel: "none" },
} as const;
export type ActionKey = keyof typeof ACTIONS;

export type Person = {
  stage: string; intent: number; consentAds?: string; fromLeadOrCrm: boolean;
  probs: Partial<Record<"qualified" | "meeting_booked" | "meeting_attended" | "reservation" | "purchase", number>>;
  /** Counts in the last 14 days. */
  recent: { pricing: number; visitRequest: number; unitViews: number; projectViews: number; noShow: number };
  waitingOnWhatsApp: boolean;
  /** Days since we last contacted them (WhatsApp out, meeting, CRM stage change); null = never. */
  daysSinceContact: number | null;
};
export type Nba = { action: ActionKey; message: MessageStage | null; priority: number; why: string[] };

/**
 * One action per person, in this order: don't (lost / no consent), answer who is
 * waiting, the sales step for their stage, a call for the hottest leads, then
 * ads with the message for where they are. Nobody is contacted twice in two days.
 */
export function nextBestAction(p: Person): Nba {
  const pr = (k: keyof Person["probs"]) => p.probs[k] ?? null;
  const hot = (pr("purchase") ?? 0) >= 0.25 || (pr("meeting_booked") ?? 0) >= 0.4 || p.intent >= 70 || p.recent.visitRequest > 0;
  const contactedRecently = p.daysSinceContact != null && p.daysSinceContact < 2;
  const adsAllowed = p.consentAds !== "denied" && (p.consentAds === "granted" || p.fromLeadOrCrm);

  if (p.stage === "lost") return { action: "leave", message: null, priority: 0, why: ["Marked lost by sales"] };
  if (p.waitingOnWhatsApp) return { action: "whatsapp_reply", message: null, priority: 100, why: ["Sent a WhatsApp message that hasn't been answered"] };
  if (p.stage === "purchase" || p.stage === "owner") return adsAllowed ? { action: "referral", message: "owner", priority: 20, why: ["Bought — out of acquisition ads, into referral and upsell"] } : { action: "leave", message: null, priority: 0, why: ["Bought; no ads consent"] };
  if (p.stage === "reservation") return { action: "contract", message: null, priority: 80, why: ["Reserved — next step is the contract", ...(pr("purchase") != null ? [`${Math.round(pr("purchase")! * 100)}% chance to buy`] : [])] };
  if (p.recent.noShow > 0 && p.stage === "meeting_booked") return { action: "rebook", message: "visit", priority: 85, why: ["Missed the meeting in the last 14 days"] };
  if (p.stage === "meeting_booked") return { action: "remind_meeting", message: null, priority: 60, why: ["Meeting booked — remind them, keep them out of lead-gen ads"] };
  if (p.stage === "meeting_attended") return { action: "after_visit", message: "pricing", priority: 75, why: ["Visited — send matching units and the payment plan", ...(pr("reservation") != null ? [`${Math.round(pr("reservation")! * 100)}% chance to reserve`] : [])] };
  if (hot && !contactedRecently && (p.stage === "lead" || p.stage === "qualified" || p.stage === "engaged" || p.stage === "cold")) {
    const why = [
      ...(pr("purchase") != null ? [`${Math.round(pr("purchase")! * 100)}% chance to buy`] : []), ...(pr("meeting_booked") != null ? [`${Math.round(pr("meeting_booked")! * 100)}% chance to book a meeting`] : []),
      ...(p.intent >= 70 ? [`Intent ${p.intent}`] : []), ...(p.recent.visitRequest ? ["Asked for a visit"] : []),
    ];
    return { action: "call_now", message: "visit", priority: 90, why };
  }
  if (contactedRecently && hot) return { action: "wait", message: null, priority: 10, why: [`Contacted ${p.daysSinceContact === 0 ? "today" : "yesterday"} — give them a day`] };
  if (!adsAllowed) return { action: "leave", message: null, priority: 0, why: [p.consentAds === "denied" ? "Said no to ads" : "No ads consent (website-only visitor)"] };
  const message: MessageStage = p.stage === "cold" ? "reengage" : p.recent.pricing ? "pricing" : p.recent.unitViews ? "units" : p.recent.projectViews ? "features" : "awareness";
  const why = message === "pricing" ? ["Looked at prices recently"] : message === "units" ? ["Looked at units recently"] : message === "features" ? ["Looked at the project recently"] : message === "reengage" ? ["Quiet for over 60 days"] : ["No strong signal yet"];
  return { action: "ads", message, priority: 30 + Math.round(p.intent / 5), why };
}
