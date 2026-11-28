import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { parseRule, type Cond, type Group } from "@/modules/audiences/rules";
import { evaluateAudience } from "@/modules/audiences/evaluate";
import { addDestination, syncDestination } from "@/modules/activation/sync";

/**
 * Journeys: automated remarketing / retention sequences. Each step is an
 * audience (people at that point of the funnel, and not further along), with
 * the message and creatives it should get; the exit audience is the suppression
 * list. Activating creates the audiences and keeps them synced to an ad account;
 * the ads themselves are created through the campaign wizard (and its approvals).
 * Worker-safe.
 */

export type Step = { key: string; name: string; message: string; creativeHint: string; frequencyPerWeek: number; rule: Group };
export type JourneyTemplate = { key: string; name: string; why: string; needsProject?: boolean; steps: (p?: string) => Step[]; exit: (p?: string) => Group };

const proj = (p?: string): Cond[] => (p ? [{ kind: "project", projectId: p }] : []);

export const JOURNEY_TEMPLATES: JourneyTemplate[] = [
  {
    key: "project_funnel", name: "Project funnel: awareness → visit", needsProject: true,
    why: "Each person sees the message for where they are: video, features, unit types, payment plans, then a visit offer. People with a meeting leave; buyers are excluded.",
    steps: (p) => [
      { key: "awareness", name: "Awareness", message: "Show the project video", creativeHint: "Project video (15–30 s), lifestyle", frequencyPerWeek: 3, rule: { op: "and", items: [...proj(p), { kind: "stage", in: ["visitor", "engaged", "lead", "qualified", "cold"] }] } },
      { key: "features", name: "Project interest", message: "Show the project's features and location", creativeHint: "Carousel of amenities and the master plan", frequencyPerWeek: 3,
        rule: { op: "and", items: [...proj(p), { op: "or", items: [{ kind: "event", type: "project_view", days: 30 }, { kind: "event", type: "brochure_download", days: 30 }, { kind: "event", type: "video_complete", days: 30 }] }] } },
      { key: "units", name: "Unit interest", message: "Show the unit types that fit", creativeHint: "Unit layouts and sizes", frequencyPerWeek: 3, rule: { op: "and", items: [...proj(p), { kind: "event", type: "unit_view", days: 30 }] } },
      { key: "pricing", name: "Pricing interest", message: "Show the payment plans", creativeHint: "Down payment and instalment years, clearly", frequencyPerWeek: 4,
        rule: { op: "and", items: [...proj(p), { op: "or", items: [{ kind: "event", type: "price_view", days: 21 }, { kind: "event", type: "payment_plan_view", days: 21 }, { kind: "event", type: "whatsapp_pricing", days: 21 }] }] } },
      { key: "visit", name: "High intent", message: "Offer a sales consultation or a site visit", creativeHint: "“Book your visit” with WhatsApp / call button", frequencyPerWeek: 5,
        rule: { op: "and", items: [...proj(p), { op: "or", items: [{ kind: "score", score: "intent", op: ">=", value: 60 }, { kind: "event", type: "payment_plan_view", count: 2, op: ">=", days: 14 }, { kind: "event", type: "whatsapp_meeting_request", days: 14 }] }] } },
    ],
    exit: () => ({ op: "and", items: [{ kind: "stage", in: ["meeting_booked", "meeting_attended", "reservation", "purchase", "owner", "lost"] }] }),
  },
  {
    key: "no_show_recovery", name: "Missed meeting → re-book",
    why: "People who missed their visit get a reminder and a new slot until they come or reserve.",
    steps: () => [
      { key: "rebook", name: "Re-book the visit", message: "We missed you — pick a new time", creativeHint: "Short video of the show units + booking button", frequencyPerWeek: 4, rule: { op: "and", items: [{ kind: "event", type: "meeting_no_show", days: 30 }] } },
    ],
    exit: () => ({ op: "and", items: [{ kind: "stage", in: ["meeting_attended", "reservation", "purchase", "owner", "lost"] }] }),
  },
  {
    key: "owner_referral", name: "Owners: referral and upsell",
    why: "Buyers leave acquisition campaigns and get referral offers and new phases instead.",
    steps: () => [
      { key: "referral", name: "Referral", message: "Refer a friend and get a reward", creativeHint: "Owner testimonial + referral offer", frequencyPerWeek: 2, rule: { op: "and", items: [{ kind: "stage", in: ["purchase", "owner"] }] } },
    ],
    exit: () => ({ op: "and", items: [{ kind: "consent", purpose: "marketing", status: "denied" }] }),
  },
];

/**
 * The audience of step i: its own rule, not in a later step (people sit in the furthest
 * step they qualify for), and not in the exit list.
 */
export function stepAudienceRule(steps: Step[], i: number, exit: Group): Group {
  const later = steps.slice(i + 1).map((s) => ({ ...s.rule, not: true }));
  return parseRule({ op: "and", items: [steps[i].rule, ...later, { ...exit, not: true }] });
}

export async function createJourney(clientId: string, companyId: string | null, templateKey: string, projectId: string | undefined, userId: string) {
  const t = JOURNEY_TEMPLATES.find((x) => x.key === templateKey);
  if (!t) throw new Error("Unknown journey template.");
  if (t.needsProject && !projectId) throw new Error("Choose the project this journey is for.");
  const project = projectId ? await db.project.findFirst({ where: { id: projectId, clientId } }) : null;
  return db.journey.create({
    data: {
      clientId, companyId, name: project ? `${t.name} — ${project.name}` : t.name, template: t.key,
      steps: t.steps(projectId) as unknown as Prisma.InputJsonValue, exitRule: t.exit(projectId) as unknown as Prisma.InputJsonValue, createdById: userId,
    },
  });
}

/** Creates (or refreshes) one audience per step plus the exit list, evaluates them and syncs them to the ad account. */
export async function activateJourney(clientId: string, journeyId: string, accountId: string, userId: string) {
  const j = await db.journey.findFirstOrThrow({ where: { id: journeyId, clientId } });
  const steps = j.steps as unknown as Step[];
  const exit = parseRule(j.exitRule ?? { op: "and", items: [{ kind: "stage", in: ["purchase"] }] });
  const upsertAudience = async (key: string, name: string, rule: Group, description: string) => {
    const existing = await db.audience.findFirst({ where: { journeyId: j.id, template: `journey:${key}` } });
    const data = { name: `${j.name} · ${name}`.slice(0, 120), rule: rule as unknown as Prisma.InputJsonValue, description, status: "active" };
    return existing ? db.audience.update({ where: { id: existing.id }, data }) : db.audience.create({ data: { ...data, clientId, companyId: j.companyId, journeyId: j.id, template: `journey:${key}`, createdById: userId } });
  };
  const exitAud = await upsertAudience("exit", "Exit (exclude)", exit, "People who left this journey — use as an exclusion in its ad sets.");
  const stepAuds = [];
  for (const [i, s] of steps.entries()) stepAuds.push(await upsertAudience(s.key, `${i + 1}. ${s.name}`, stepAudienceRule(steps, i, exit), `${s.message}. Creatives: ${s.creativeHint}. Frequency: up to ${s.frequencyPerWeek} a week.`));
  for (const a of [exitAud, ...stepAuds]) {
    await evaluateAudience(a.id);
    const d = await addDestination(clientId, a.id, accountId, userId);
    // Synced now, so the step links to the campaign wizard right away (errors stay on the destination and retry).
    await syncDestination(d.id);
  }
  await db.journey.update({ where: { id: j.id }, data: { status: "active", accountId, activatedAt: new Date(), activatedById: userId } });
  await trackJourney(j.id);
}

/** Pauses the journey's audiences (their platform copies stop updating; ads are paused by the user). */
export async function pauseJourney(clientId: string, journeyId: string) {
  const j = await db.journey.findFirstOrThrow({ where: { id: journeyId, clientId } });
  await db.audience.updateMany({ where: { journeyId: j.id }, data: { status: "paused" } });
  await db.journey.update({ where: { id: j.id }, data: { status: "paused" } });
}

/** Records who is at which step, who moved forward and who left. */
export async function trackJourney(journeyId: string) {
  const j = await db.journey.findUnique({ where: { id: journeyId } });
  if (!j || j.status !== "active") return;
  const steps = j.steps as unknown as Step[];
  const auds = await db.audience.findMany({ where: { journeyId }, select: { id: true, template: true } });
  const now = new Date();
  const exitId = auds.find((a) => a.template === "journey:exit")?.id;
  if (exitId) {
    const out = await db.audienceMember.findMany({ where: { audienceId: exitId, leftAt: null }, select: { customerId: true } });
    for (let i = 0; i < out.length; i += 5000)
      await db.journeyEnrollment.updateMany({ where: { journeyId, customerId: { in: out.slice(i, i + 5000).map((o) => o.customerId) }, exitedAt: null }, data: { exitedAt: now, exitReason: "Reached the exit (meeting, purchase or lost)" } });
  }
  for (const [i, s] of steps.entries()) {
    const aud = auds.find((a) => a.template === `journey:${s.key}`);
    if (!aud) continue;
    const members = (await db.audienceMember.findMany({ where: { audienceId: aud.id, leftAt: null }, select: { customerId: true } })).map((m) => m.customerId);
    if (!members.length) continue;
    const known = await db.journeyEnrollment.findMany({ where: { journeyId, customerId: { in: members } }, select: { customerId: true, step: true } });
    const byId = new Map(known.map((k) => [k.customerId, k.step]));
    const fresh = members.filter((m) => !byId.has(m));
    const moved = members.filter((m) => byId.has(m) && byId.get(m) !== i);
    if (fresh.length) await db.journeyEnrollment.createMany({ data: fresh.map((customerId) => ({ journeyId, customerId, step: i, enteredAt: now, stepAt: now })), skipDuplicates: true });
    if (moved.length) await db.journeyEnrollment.updateMany({ where: { journeyId, customerId: { in: moved } }, data: { step: i, stepAt: now, exitedAt: null, exitReason: "" } });
  }
}

export async function trackAllJourneys(): Promise<number> {
  const js = await db.journey.findMany({ where: { status: "active" }, select: { id: true } });
  for (const j of js) await trackJourney(j.id).catch((e) => console.error("[journeys]", j.id, (e as Error).message));
  return js.length;
}
