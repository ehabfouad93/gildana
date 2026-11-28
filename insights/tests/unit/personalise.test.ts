import { describe, expect, it } from "vitest";
import { guessStage, languageOf, nextBestAction, type Person } from "@/modules/personalise/rules";

describe("creative message stage", () => {
  const c = (headline: string, extra: Partial<Parameters<typeof guessStage>[0]> = {}) => guessStage({ headline, body: "", name: "", format: "image", ...extra });
  it("reads the copy (English and Arabic)", () => {
    expect(c("10% down, 8 years to pay")).toBe("pricing");
    expect(c("نظام سداد حتى 10 سنوات")).toBe("pricing");
    expect(c("Book your visit this weekend")).toBe("visit");
    expect(c("شقق 3 غرف بإطلالة على البحر")).toBe("units");
  });
  it("falls back to where the ad ran", () => {
    expect(c("Life by the sea", { format: "video", adSetStage: "prospecting" })).toBe("awareness");
    expect(c("Life by the sea", { adSetStage: "retargeting" })).toBe("features");
    expect(c("Thank you for choosing us", { adSetStage: "retention" })).toBe("owner");
  });
  it("language", () => {
    expect(languageOf("شقة")).toBe("ar");
    expect(languageOf("Villa")).toBe("en");
  });
});

describe("next best action", () => {
  const base: Person = { stage: "lead", intent: 20, fromLeadOrCrm: true, probs: {}, recent: { pricing: 0, visitRequest: 0, unitViews: 0, projectViews: 0, noShow: 0 }, waitingOnWhatsApp: false, daysSinceContact: null };
  it("someone waiting on WhatsApp comes first", () => {
    expect(nextBestAction({ ...base, waitingOnWhatsApp: true, stage: "meeting_booked" }).action).toBe("whatsapp_reply");
  });
  it("hot leads get a call — unless contacted in the last two days", () => {
    expect(nextBestAction({ ...base, probs: { purchase: 0.4 } })).toMatchObject({ action: "call_now", why: ["40% chance to buy"] });
    expect(nextBestAction({ ...base, probs: { purchase: 0.4 }, daysSinceContact: 1 }).action).toBe("wait");
  });
  it("the sales step for each stage", () => {
    expect(nextBestAction({ ...base, stage: "meeting_booked" }).action).toBe("remind_meeting");
    expect(nextBestAction({ ...base, stage: "meeting_booked", recent: { ...base.recent, noShow: 1 } }).action).toBe("rebook");
    expect(nextBestAction({ ...base, stage: "meeting_attended" }).action).toBe("after_visit");
    expect(nextBestAction({ ...base, stage: "reservation" }).action).toBe("contract");
    expect(nextBestAction({ ...base, stage: "purchase" })).toMatchObject({ action: "referral", message: "owner" });
  });
  it("otherwise ads with the message for where they are", () => {
    expect(nextBestAction({ ...base, recent: { ...base.recent, pricing: 2 } })).toMatchObject({ action: "ads", message: "pricing" });
    expect(nextBestAction({ ...base, stage: "cold" })).toMatchObject({ action: "ads", message: "reengage" });
    expect(nextBestAction(base)).toMatchObject({ action: "ads", message: "awareness" });
  });
  it("respects consent and lost", () => {
    expect(nextBestAction({ ...base, consentAds: "denied" }).action).toBe("leave");
    expect(nextBestAction({ ...base, fromLeadOrCrm: false }).action).toBe("leave");
    expect(nextBestAction({ ...base, fromLeadOrCrm: false, consentAds: "granted" }).action).toBe("ads");
    expect(nextBestAction({ ...base, stage: "lost", waitingOnWhatsApp: true }).action).toBe("leave");
  });
});
