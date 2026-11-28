import type { Group } from "./rules";

/** Ready-made audiences. `project` is filled in when the template needs one. */
export type Template = { key: string; name: string; why: string; needsProject?: boolean; suppression?: boolean; rule: (projectId?: string) => Group };

export const TEMPLATES: Template[] = [
  {
    key: "high_intent_project", name: "High intent for a project", needsProject: true,
    why: "Looked at the payment plan, came back at least twice this week, intent 60+, no reservation yet — ready for a visit offer.",
    rule: (p) => ({ op: "and", items: [
      { kind: "project", projectId: p! }, { kind: "event", type: "payment_plan_view", days: 30 },
      { kind: "visits", op: ">=", count: 2, days: 7 }, { kind: "score", score: "intent", op: ">=", value: 60 },
      { kind: "event", type: "reservation", not: true },
    ] }),
  },
  {
    key: "pricing_no_meeting", name: "Pricing interest, no meeting yet",
    why: "Viewed prices or the payment plan in the last 14 days but never booked a meeting — show payment plans and a booking call to action.",
    rule: () => ({ op: "and", items: [
      { op: "or", items: [{ kind: "event", type: "price_view", days: 14 }, { kind: "event", type: "payment_plan_view", days: 14 }] },
      { kind: "event", type: "meeting_booked", not: true }, { kind: "event", type: "meeting_booking", not: true },
    ] }),
  },
  {
    key: "engaged_not_lead", name: "Website engaged, not a lead yet",
    why: "Identified visitors who looked at units or prices but haven't sent a form — retarget with the project's best units.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["engaged", "visitor"] }, { kind: "visits", op: ">=", count: 2, days: 30 }] }),
  },
  {
    key: "fresh_leads", name: "New leads (last 7 days)",
    why: "Leads from the last week who haven't reached qualification — warm them up while sales calls them.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["lead"] }, { kind: "seen", field: "first", within: true, days: 7 }] }),
  },
  {
    key: "meeting_booked", name: "Meeting booked — suppress from lead-gen", suppression: true,
    why: "Exclude from lead-generation campaigns: they're already talking to sales.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["meeting_booked", "meeting_attended", "reservation"] }] }),
  },
  {
    key: "purchasers", name: "Purchasers — exclude from acquisition", suppression: true,
    why: "Exclude buyers from acquisition campaigns; use them for referral and upsell instead.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["purchase", "owner"] }] }),
  },
  {
    key: "owners_referral", name: "Owners — referral and upsell",
    why: "People who bought: referral programme, new phases, add-ons.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["purchase", "owner"] }, { kind: "consent", purpose: "marketing", status: "granted" }] }),
  },
  {
    key: "no_show", name: "Missed their meeting",
    why: "Booked but didn't come — reminder and a new slot.",
    rule: () => ({ op: "and", items: [{ kind: "event", type: "meeting_no_show", days: 30 }, { kind: "event", type: "reservation", not: true }] }),
  },
  {
    key: "cold_leads", name: "Cold leads (30–90 days quiet)",
    why: "Leads with no activity for a month, not lost — re-engage with a new offer before they go stale.",
    rule: () => ({ op: "and", items: [{ kind: "stage", in: ["lead", "qualified", "cold"] }, { kind: "seen", field: "last", within: false, days: 30 }, { kind: "seen", field: "last", within: true, days: 90 }] }),
  },
];

export const templateByKey = (k: string) => TEMPLATES.find((t) => t.key === k);
