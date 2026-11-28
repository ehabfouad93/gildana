import { describe, expect, it } from "vitest";
import { conversations, median, summary } from "@/modules/whatsapp/stats";

const t = (min: number) => new Date(Date.UTC(2026, 10, 20, 10, 0) + min * 60_000);

describe("WhatsApp conversations", () => {
  const evs = [
    { customerId: "a", type: "whatsapp_in", at: t(0), detail: "price?" }, { customerId: "a", type: "whatsapp_pricing", at: t(0) },
    { customerId: "a", type: "whatsapp_in", at: t(2) }, { customerId: "a", type: "whatsapp_out", at: t(10), agent: "Omar" },
    { customerId: "a", type: "whatsapp_in", at: t(60), detail: "can I visit Friday?" }, { customerId: "a", type: "whatsapp_meeting_request", at: t(60) },
    { customerId: "a", type: "whatsapp_out", at: t(150), agent: "Omar" },
    { customerId: "b", type: "whatsapp_in", at: t(30), detail: "hello" },
  ];
  const meetings = new Map([["a", [t(60 * 24 * 3)]]]);
  const cs = conversations(evs, meetings);

  it("response time is from the first unanswered message to the reply", () => {
    expect(cs.find((c) => c.customerId === "a")!.responseMins).toEqual([10, 90]);
  });
  it("unanswered conversations come first and show how long they wait", () => {
    expect(cs[0].customerId).toBe("b");
    expect(cs[0].waitingSince).toEqual(t(30));
  });
  it("signals, agent, last message, meeting afterwards", () => {
    expect(cs.find((c) => c.customerId === "a")).toMatchObject({ pricing: 1, visitRequests: 1, agent: "Omar", lastText: "can I visit Friday?", meetingAfter: true, messagesIn: 3, messagesOut: 2 });
  });
  it("summary", () => {
    const s = summary(cs, t(200));
    expect(s).toMatchObject({ conversations: 2, messagesIn: 4, messagesOut: 2, medianResponseMins: 50, waitingOverHour: 1, pricing: 1, visitRequests: 1, toMeeting: 0.5 });
    expect(s.agents.find((x) => x.agent === "Omar")).toMatchObject({ conversations: 1, meetings: 1 });
    expect(median([1, 2, 3, 10])).toBe(3);
  });
});
