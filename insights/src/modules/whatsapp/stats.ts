/**
 * WhatsApp conversation intelligence — pure, unit-tested. Messages arrive from
 * the CRM (Revenect) as whatsapp_in / whatsapp_out events; buying signals as
 * whatsapp_pricing / whatsapp_meeting_request.
 */

export type WaEvent = { customerId: string; type: string; at: Date; agent?: string | null; detail?: string | null };
export type Conversation = {
  customerId: string; messagesIn: number; messagesOut: number; firstAt: Date; lastAt: Date; lastIn: Date | null;
  /** Waiting for a reply since (the first unanswered message), or null. */
  waitingSince: Date | null; responseMins: number[]; pricing: number; visitRequests: number; agent: string | null; lastText: string;
  meetingAfter: boolean;
};

const MIN = 60_000;

export function conversations(events: WaEvent[], meetings: Map<string, Date[]> = new Map(), meetingDays = 14): Conversation[] {
  const by = new Map<string, WaEvent[]>();
  for (const e of events) by.set(e.customerId, [...(by.get(e.customerId) ?? []), e]);
  const out: Conversation[] = [];
  for (const [customerId, evs] of by) {
    const msgs = evs.filter((e) => e.type === "whatsapp_in" || e.type === "whatsapp_out").sort((a, b) => +a.at - +b.at);
    if (!msgs.length) continue;
    let waiting: Date | null = null;
    const responseMins: number[] = [];
    for (const m of msgs) {
      if (m.type === "whatsapp_in") { if (!waiting) waiting = m.at; }
      else if (waiting) { responseMins.push(Math.round((+m.at - +waiting) / MIN)); waiting = null; }
    }
    const firstAt = msgs[0].at;
    const meet = (meetings.get(customerId) ?? []).some((t) => +t >= +firstAt && +t - +firstAt <= meetingDays * 86_400_000);
    const ins = msgs.filter((m) => m.type === "whatsapp_in");
    out.push({
      customerId, messagesIn: ins.length, messagesOut: msgs.length - ins.length, firstAt, lastAt: msgs.at(-1)!.at, lastIn: ins.at(-1)?.at ?? null,
      waitingSince: waiting, responseMins, pricing: evs.filter((e) => e.type === "whatsapp_pricing").length, visitRequests: evs.filter((e) => e.type === "whatsapp_meeting_request").length,
      agent: [...msgs].reverse().find((m) => m.agent)?.agent ?? null, lastText: [...msgs].reverse().find((m) => m.detail)?.detail ?? "", meetingAfter: meet,
    });
  }
  return out.sort((a, b) => (b.waitingSince ? 1 : 0) - (a.waitingSince ? 1 : 0) || +b.lastAt - +a.lastAt);
}

export const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

export function summary(cs: Conversation[], now = new Date()) {
  const resp = cs.flatMap((c) => c.responseMins);
  const agents = new Map<string, Conversation[]>();
  for (const c of cs) agents.set(c.agent ?? "Unassigned", [...(agents.get(c.agent ?? "Unassigned") ?? []), c]);
  return {
    conversations: cs.length, messagesIn: cs.reduce((a, c) => a + c.messagesIn, 0), messagesOut: cs.reduce((a, c) => a + c.messagesOut, 0),
    medianResponseMins: median(resp), within15: resp.length ? resp.filter((m) => m <= 15).length / resp.length : null,
    waitingOverHour: cs.filter((c) => c.waitingSince && +now - +c.waitingSince > 60 * MIN).length,
    pricing: cs.filter((c) => c.pricing > 0).length, visitRequests: cs.filter((c) => c.visitRequests > 0).length,
    toMeeting: cs.length ? cs.filter((c) => c.meetingAfter).length / cs.length : null,
    // Do pricing questions answered fast turn into meetings more often? (Same people, so read as a hint, not proof.)
    meetingRateAnsweredFast: rate(cs.filter((c) => c.responseMins[0] != null && c.responseMins[0] <= 15)),
    meetingRateAnsweredSlow: rate(cs.filter((c) => c.responseMins[0] != null && c.responseMins[0] > 60)),
    agents: [...agents.entries()].map(([agent, list]) => ({ agent, conversations: list.length, medianResponseMins: median(list.flatMap((c) => c.responseMins)), waiting: list.filter((c) => c.waitingSince).length, meetings: list.filter((c) => c.meetingAfter).length }))
      .sort((a, b) => b.conversations - a.conversations),
  };
}

const rate = (cs: Conversation[]) => (cs.length >= 10 ? { n: cs.length, rate: cs.filter((c) => c.meetingAfter).length / cs.length } : null);
