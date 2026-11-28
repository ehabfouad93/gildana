import type { Platform } from "@prisma/client";

/**
 * Multi-touch attribution — pure and unit-tested.
 *
 * Touches are what brought a person in: ad lead forms (with their campaign,
 * ad set and ad) and website visits from ads, search, social, email or other
 * sites (direct visits are not touches — "last non-direct"). Every outcome
 * gets credit spread over the touches in the `windowDays` before it, under
 * four models. Outcomes without a touch are kept as "Unattributed" so totals
 * never lose sales. This is attributed credit, not measured incrementality.
 */

export const MODELS = ["last", "first", "linear", "position"] as const;
export type Model = (typeof MODELS)[number];
export const MODEL_LABEL: Record<Model, string> = { last: "Last touch", first: "First touch", linear: "Linear", position: "Position-based (40/20/40)" };
export const OUTCOMES = ["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"] as const;
export type OutcomeType = (typeof OUTCOMES)[number];

export type Touch = { key: string; kind: "ad lead" | "website visit"; at: Date; platform: Platform | null; channel: string; campaignId: string | null; adSetId: string | null; adId: string | null };
export type Outcome = { id: string; type: string; at: Date; value: number; currency: string; projectId: string | null };
export type Credit = { touch: Touch | null; credit: number };

/** Credit per touch for one model. Touches must be the ones inside the window, oldest first. */
export function credits(model: Model, touches: Touch[]): Credit[] {
  const n = touches.length;
  if (!n) return [{ touch: null, credit: 1 }];
  if (model === "last") return [{ touch: touches[n - 1], credit: 1 }];
  if (model === "first") return [{ touch: touches[0], credit: 1 }];
  if (model === "linear") return touches.map((t) => ({ touch: t, credit: 1 / n }));
  if (n === 1) return [{ touch: touches[0], credit: 1 }];
  if (n === 2) return touches.map((t) => ({ touch: t, credit: 0.5 }));
  return touches.map((t, i) => ({ touch: t, credit: i === 0 || i === n - 1 ? 0.4 : 0.2 / (n - 2) }));
}

/** Touches in the window before the outcome (inclusive), oldest first. */
export function inWindow(touches: Touch[], at: Date, windowDays: number): Touch[] {
  const from = at.getTime() - windowDays * 86_400_000;
  return touches.filter((t) => +t.at <= +at && +t.at >= from).sort((a, b) => +a.at - +b.at);
}

/** Which ad platform a website visit came from (click id first, then utm_source / referrer). */
export function platformOf(v: { clickIdType: string; utmSource: string; refHost: string; channel: string }): Platform | null {
  const ids: Record<string, Platform> = { fbclid: "META", gclid: "GOOGLE", ttclid: "TIKTOK", li_fat_id: "LINKEDIN", ScCid: "SNAPCHAT", dclid: "DV360", sapid: "STACKADAPT" };
  if (ids[v.clickIdType]) return ids[v.clickIdType];
  if (!/^Paid/.test(v.channel) && v.channel !== "Display") return null;
  const s = `${v.utmSource} ${v.refHost}`.toLowerCase();
  if (/dv360|display.?video|doubleclick/.test(s)) return "DV360";
  if (/stackadapt/.test(s)) return "STACKADAPT";
  if (/facebook|instagram|\bfb\b|\big\b|meta/.test(s)) return "META";
  if (/google|youtube|adwords/.test(s)) return "GOOGLE";
  if (/tiktok/.test(s)) return "TIKTOK";
  if (/linkedin/.test(s)) return "LINKEDIN";
  if (/snap/.test(s)) return "SNAPCHAT";
  return null;
}

export type CampaignRef = { id: string; name: string; externalId: string; platform: Platform };

/** utm_campaign → campaign: by its id (from {{campaign.id}}) or its exact name, on the same platform when known. */
export function campaignOf(utmCampaign: string, platform: Platform | null, campaigns: CampaignRef[]): string | null {
  const u = utmCampaign.trim().toLowerCase();
  if (!u) return null;
  const same = campaigns.filter((c) => !platform || c.platform === platform);
  return (same.find((c) => c.externalId.toLowerCase() === u) ?? same.find((c) => c.name.trim().toLowerCase() === u))?.id ?? null;
}

export type Row = {
  outcomeEventId: string; outcome: string; model: Model; touchKey: string; touchKind: string; platform: Platform | null; channel: string;
  campaignId: string | null; adSetId: string | null; adId: string | null; projectId: string | null; credit: number; value: number; currency: string; occurredAt: Date; touchAt: Date | null;
};

/** All attribution rows for one person. */
export function attribute(outcomes: Outcome[], touches: Touch[], windowDays = 90): Row[] {
  const out: Row[] = [];
  for (const o of outcomes) {
    const w = inWindow(touches, o.at, windowDays);
    for (const model of MODELS) {
      // One row per touch and model; a touch that appears twice (same key) is merged.
      const merged = new Map<string, Credit>();
      for (const c of credits(model, w)) {
        const k = c.touch?.key ?? "none";
        const prev = merged.get(k);
        merged.set(k, { touch: c.touch, credit: (prev?.credit ?? 0) + c.credit });
      }
      for (const [k, c] of merged) {
        const t = c.touch;
        out.push({
          outcomeEventId: o.id, outcome: o.type, model, touchKey: k, touchKind: t?.kind ?? "none", platform: t?.platform ?? null, channel: t?.channel ?? "Unattributed",
          campaignId: t?.campaignId ?? null, adSetId: t?.adSetId ?? null, adId: t?.adId ?? null, projectId: o.projectId,
          credit: c.credit, value: o.value * c.credit, currency: o.currency, occurredAt: o.at, touchAt: t?.at ?? null,
        });
      }
    }
  }
  return out;
}

// ───────── incrementality (holdout experiments) ─────────

/** Deterministic holdout assignment: the same person is always in the same group of the same experiment. */
export function inHoldout(customerId: string, experimentId: string, pct: number): boolean {
  let h = 2166136261;
  const s = `${experimentId}:${customerId}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) < pct * 100;
}

export type Lift = {
  treated: { n: number; k: number; rate: number }; holdout: { n: number; k: number; rate: number };
  diff: number; low: number; high: number; relative: number | null; incremental: number; pValue: number; significant: boolean; enough: boolean;
};

const normCdf = (z: number) => { // Abramowitz–Stegun
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};

/** Difference in conversion rate (treated − holdout) with a 95% interval and a two-sided p-value. */
export function lift(nT: number, kT: number, nH: number, kH: number): Lift {
  const rT = nT ? kT / nT : 0, rH = nH ? kH / nH : 0;
  const se = Math.sqrt((nT ? (rT * (1 - rT)) / nT : 0) + (nH ? (rH * (1 - rH)) / nH : 0));
  const diff = rT - rH;
  const pooled = nT + nH ? (kT + kH) / (nT + nH) : 0;
  const se0 = Math.sqrt(pooled * (1 - pooled) * ((nT ? 1 / nT : 0) + (nH ? 1 / nH : 0)));
  const z = se0 ? diff / se0 : 0;
  const pValue = se0 ? 2 * (1 - normCdf(Math.abs(z))) : 1;
  const enough = nT >= 100 && nH >= 100 && kT + kH >= 10;
  return {
    treated: { n: nT, k: kT, rate: rT }, holdout: { n: nH, k: kH, rate: rH }, diff, low: diff - 1.96 * se, high: diff + 1.96 * se,
    relative: rH ? diff / rH : null, incremental: diff * nT, pValue, significant: enough && pValue < 0.05, enough,
  };
}
