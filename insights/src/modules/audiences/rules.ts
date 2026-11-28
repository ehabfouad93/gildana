import { z } from "zod";
import { EVENT_LABEL, STAGES, STAGE_LABEL, type Stage } from "@/modules/customers/profile";

/**
 * Audience rules — a tree of AND / OR groups over customer attributes, events,
 * website visits, consent, scores and other audiences. Pure and unit-tested;
 * src/modules/audiences/evaluate.ts compiles the same tree to SQL.
 */

const num = z.number().finite();
const op = z.enum([">=", "<="]);

export const condSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stage"), in: z.array(z.enum(STAGES)).min(1), not: z.boolean().optional() }),
  z.object({ kind: z.literal("project"), projectId: z.string().min(1), not: z.boolean().optional() }),
  z.object({ kind: z.literal("score"), score: z.enum(["intent", "value", "identity", "probability"]), op, value: num.min(0).max(100) }),
  z.object({
    kind: z.literal("event"), type: z.string().min(1).max(60), projectId: z.string().optional(),
    op: op.optional(), count: z.number().int().min(1).max(1000).optional(),
    days: z.number().int().min(1).max(3650).optional(), from: z.string().optional(), to: z.string().optional(),
    /** Never did it (in the window). */
    not: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("visits"), op, count: z.number().int().min(0).max(1000), days: z.number().int().min(1).max(3650) }),
  z.object({ kind: z.literal("consent"), purpose: z.enum(["ads", "marketing", "analytics", "whatsapp"]), status: z.enum(["granted", "denied"]) }),
  z.object({ kind: z.literal("source"), value: z.string().min(1).max(60), not: z.boolean().optional() }),
  z.object({ kind: z.literal("contact"), has: z.enum(["phone", "email", "any"]) }),
  z.object({ kind: z.literal("seen"), field: z.enum(["first", "last"]), within: z.boolean(), days: z.number().int().min(1).max(3650) }),
  z.object({ kind: z.literal("city"), in: z.array(z.string().min(1).max(80)).min(1) }),
  z.object({ kind: z.literal("budget"), op, value: num.min(0) }),
  z.object({ kind: z.literal("audience"), audienceId: z.string().min(1), not: z.boolean().optional() }),
  /** A trained model's probability (only people the model scores; see Revenue → Models). */
  z.object({ kind: z.literal("model"), target: z.enum(["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase"]), op, value: num.min(0).max(100) }),
]);
export type Cond = z.infer<typeof condSchema>;
export type Group = { op: "and" | "or"; items: (Group | Cond)[]; not?: boolean };

export const groupSchema: z.ZodType<Group> = z.lazy(() => z.object({ op: z.enum(["and", "or"]), items: z.array(z.union([groupSchema, condSchema])).min(1).max(40), not: z.boolean().optional() }));

export const isGroup = (x: Group | Cond): x is Group => "items" in x;

/** Parses stored or submitted JSON; throws a readable error. Max depth 4. */
export function parseRule(raw: unknown): Group {
  const r = groupSchema.safeParse(raw);
  if (!r.success) throw new Error(`Invalid audience rule: ${r.error.issues[0]?.path.join(".")} ${r.error.issues[0]?.message}`);
  const depth = (g: Group): number => 1 + Math.max(0, ...g.items.filter(isGroup).map(depth));
  if (depth(r.data) > 4) throw new Error("Rules can nest at most 4 groups deep.");
  return r.data;
}

/** The audiences a rule refers to (to refuse cycles). */
export function referencedAudiences(g: Group): string[] {
  return g.items.flatMap((x) => (isGroup(x) ? referencedAudiences(x) : x.kind === "audience" ? [x.audienceId] : []));
}

// ───────── words ─────────

export type Names = { projects: Record<string, string>; audiences: Record<string, string> };

const window = (c: { days?: number; from?: string; to?: string }) =>
  c.days ? ` in the last ${c.days} day${c.days === 1 ? "" : "s"}` : c.from || c.to ? ` between ${c.from ?? "the start"} and ${c.to ?? "today"}` : "";

export function describeCond(c: Cond, n: Names): string {
  switch (c.kind) {
    case "stage": return `${c.not ? "Stage is not" : "Stage is"} ${c.in.map((s) => STAGE_LABEL[s as Stage]).join(" or ")}`;
    case "project": return `${c.not ? "Not interested in" : "Interested in"} ${n.projects[c.projectId] ?? "a deleted project"}`;
    case "score": return `${c.score === "probability" ? "Next-step probability" : `${c.score[0].toUpperCase()}${c.score.slice(1)} score`} ${c.op === ">=" ? "at least" : "at most"} ${c.value}${c.score === "probability" ? "%" : ""}`;
    case "event": {
      const what = `${EVENT_LABEL[c.type] ?? c.type}${c.projectId ? ` (${n.projects[c.projectId] ?? "project"})` : ""}`;
      if (c.not) return `Never: ${what}${window(c)}`;
      const times = c.count && c.count > 1 ? ` ${c.op === "<=" ? "at most" : "at least"} ${c.count} times` : c.op === "<=" && c.count ? " at most once" : "";
      return `${what}${times}${window(c)}`;
    }
    case "visits": return `Website visits ${c.op === ">=" ? "at least" : "at most"} ${c.count} in ${c.days} days`;
    case "consent": return `Consent for ${c.purpose} ${c.status}`;
    case "source": return `${c.not ? "Not from" : "From"} ${c.value}`;
    case "contact": return c.has === "any" ? "Has a phone or email" : `Has ${c.has === "phone" ? "a phone number" : "an email"}`;
    case "seen": return `${c.field === "first" ? "First" : "Last"} seen ${c.within ? "within" : "more than"} ${c.days} days ago`;
    case "city": return `City is ${c.in.join(" or ")}`;
    case "budget": return `Budget ${c.op === ">=" ? "at least" : "at most"} ${c.value.toLocaleString()}`;
    case "audience": return `${c.not ? "Not in" : "In"} audience “${n.audiences[c.audienceId] ?? "deleted"}”`;
    case "model": return `Model: chance to ${MODEL_WORD[c.target]} ${c.op === ">=" ? "at least" : "at most"} ${c.value}%`;
  }
}

const MODEL_WORD: Record<string, string> = { qualified: "be qualified", meeting_booked: "book a meeting", meeting_attended: "attend the meeting", reservation: "reserve", purchase: "buy" };

export function describe(g: Group, n: Names): string {
  const parts = g.items.map((x) => (isGroup(x) ? (x.not ? `NOT (${describe({ ...x, not: false }, n)})` : `(${describe(x, n)})`) : describeCond(x, n)));
  const s = parts.join(g.op === "and" ? " AND " : " OR ");
  return g.not ? `NOT (${s})` : s;
}

// ───────── pure evaluation (tests, previews of one person) ─────────

export type Facts = {
  stage: string; projectIds: string[]; scores: { intent: number; value: number; identity: number; probability: number | null };
  city: string; budget: number | null; hasPhone: boolean; hasEmail: boolean; sources: string[];
  firstSeenAt: Date; lastSeenAt: Date; consent: Record<string, string>;
  events: { type: string; at: Date; projectId?: string | null }[]; visits: Date[]; audiences: string[];
  /** Model probabilities 0–1 by target (absent = not scored). */
  models?: Record<string, number>;
};

const DAY = 86_400_000;
const since = (days: number, now: Date) => new Date(now.getTime() - days * DAY);

function inWindow(at: Date, c: { days?: number; from?: string; to?: string }, now: Date) {
  if (c.days && at < since(c.days, now)) return false;
  if (c.from && at < new Date(`${c.from}T00:00:00Z`)) return false;
  if (c.to && at > new Date(`${c.to}T23:59:59Z`)) return false;
  return true;
}

export function matchCond(c: Cond, f: Facts, now = new Date()): boolean {
  switch (c.kind) {
    case "stage": return c.in.includes(f.stage as Stage) !== !!c.not;
    case "project": return f.projectIds.includes(c.projectId) !== !!c.not;
    case "score": {
      const v = c.score === "probability" ? (f.scores.probability == null ? null : f.scores.probability * 100) : f.scores[c.score];
      return v != null && (c.op === ">=" ? v >= c.value : v <= c.value);
    }
    case "event": {
      const n = f.events.filter((e) => e.type === c.type && (!c.projectId || e.projectId === c.projectId) && inWindow(e.at, c, now)).length;
      if (c.not) return n === 0;
      const count = c.count ?? 1;
      return c.op === "<=" ? n >= 1 && n <= count : n >= count;
    }
    case "visits": { const n = f.visits.filter((v) => v >= since(c.days, now)).length; return c.op === ">=" ? n >= c.count : n <= c.count; }
    case "consent": return f.consent[c.purpose] === c.status;
    case "source": return f.sources.some((s) => s.toLowerCase().includes(c.value.toLowerCase())) !== !!c.not;
    case "contact": return c.has === "phone" ? f.hasPhone : c.has === "email" ? f.hasEmail : f.hasPhone || f.hasEmail;
    case "seen": { const at = c.field === "first" ? f.firstSeenAt : f.lastSeenAt; return c.within ? at >= since(c.days, now) : at < since(c.days, now); }
    case "city": return c.in.map((x) => x.toLowerCase()).includes(f.city.toLowerCase());
    case "budget": return f.budget != null && (c.op === ">=" ? f.budget >= c.value : f.budget <= c.value);
    case "audience": return f.audiences.includes(c.audienceId) !== !!c.not;
    case "model": { const v = f.models?.[c.target]; return v != null && (c.op === ">=" ? v * 100 >= c.value : v * 100 <= c.value); }
  }
}

export function matches(g: Group, f: Facts, now = new Date()): boolean {
  const r = (x: Group | Cond) => (isGroup(x) ? matches(x, f, now) : matchCond(x, f, now));
  const v = g.op === "and" ? g.items.every(r) : g.items.some(r);
  return g.not ? !v : v;
}
