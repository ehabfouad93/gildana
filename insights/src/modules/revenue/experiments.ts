import { db } from "@/lib/db";
import { inHoldout, lift } from "./attribution";

/**
 * Holdout experiments on audiences: the holdout share is never sent to the ad
 * platforms (see activation/sync.ts), everyone else is. The difference in the
 * outcome rate after entering the audience is the measured incremental effect
 * of advertising to that audience — unlike attribution, which only assigns credit.
 */

export const METRICS = ["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"] as const;

/** Running experiments of an audience, for the sync to leave their holdout out. */
export async function holdoutsOf(audienceId: string) {
  return db.experiment.findMany({ where: { audienceId, status: "running" }, select: { id: true, holdoutPct: true } });
}

export const isHeldOut = (customerId: string, exps: { id: string; holdoutPct: number }[]) => exps.some((e) => inHoldout(customerId, e.id, e.holdoutPct));

export async function experimentResult(experimentId: string) {
  const e = await db.experiment.findUniqueOrThrow({ where: { id: experimentId }, include: { audience: { select: { name: true, destinations: { select: { platform: true, status: true } } } } } });
  const end = e.endedAt ?? new Date();
  // Everyone who was in the audience at some point while the experiment ran.
  const members = await db.audienceMember.findMany({
    where: { audienceId: e.audienceId, enteredAt: { lte: end }, OR: [{ leftAt: null }, { leftAt: { gte: e.startedAt } }] },
    select: { customerId: true, enteredAt: true },
  });
  const entry = new Map(members.map((m) => [m.customerId, m.enteredAt > e.startedAt ? m.enteredAt : e.startedAt]));
  const conv = new Set<string>();
  for (let i = 0; i < members.length; i += 5000) {
    const ids = members.slice(i, i + 5000).map((m) => m.customerId);
    const evs = await db.customerEvent.findMany({ where: { customerId: { in: ids }, type: e.metric, occurredAt: { gte: e.startedAt, lte: end } }, select: { customerId: true, occurredAt: true } });
    for (const ev of evs) if (ev.occurredAt >= entry.get(ev.customerId)!) conv.add(ev.customerId);
  }
  let nT = 0, kT = 0, nH = 0, kH = 0;
  for (const m of members) {
    const h = inHoldout(m.customerId, e.id, e.holdoutPct);
    if (h) { nH++; if (conv.has(m.customerId)) kH++; } else { nT++; if (conv.has(m.customerId)) kT++; }
  }
  return { experiment: e, days: Math.max(0, Math.round((+end - +e.startedAt) / 86_400_000)), ...lift(nT, kT, nH, kH) };
}
