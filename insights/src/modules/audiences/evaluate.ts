import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { isGroup, parseRule, type Cond, type Group } from "./rules";

/**
 * Compiles an audience rule to SQL over "Customer" c and keeps memberships up
 * to date. Website events and visits are read from the tracker tables through
 * the customer's browser identifiers (visitorKey = "siteId:visitorId").
 * Worker-safe.
 */

type Proj = { id: string; name: string; slug: string; aliases: string[] };
type Ctx = { projects: Proj[]; now: Date };

const T = (days: number, now: Date) => new Date(now.getTime() - days * 86_400_000);

/** Visitor ids of c, as rows of (siteId, visitorId). */
const VISITORS = Prisma.sql`SELECT split_part(ci."visitorKey", ':', 1) AS site, split_part(ci."visitorKey", ':', 2) AS vid FROM "CustomerIdentifier" ci WHERE ci."customerId" = c.id AND ci.type = 'anon_id' AND ci."visitorKey" IS NOT NULL`;

function windowSql(col: Prisma.Sql, c: { days?: number; from?: string; to?: string }, now: Date): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  if (c.days) parts.push(Prisma.sql`${col} >= ${T(c.days, now)}`);
  if (c.from) parts.push(Prisma.sql`${col} >= ${new Date(`${c.from}T00:00:00Z`)}`);
  if (c.to) parts.push(Prisma.sql`${col} <= ${new Date(`${c.to}T23:59:59Z`)}`);
  return parts.length ? Prisma.sql` AND ${Prisma.join(parts, " AND ")}` : Prisma.empty;
}

function eventCount(c: Extract<Cond, { kind: "event" }>, x: Ctx): Prisma.Sql {
  const p = c.projectId ? x.projects.find((pr) => pr.id === c.projectId) : null;
  const crmProject = c.projectId ? Prisma.sql` AND e."projectId" = ${c.projectId}` : Prisma.empty;
  const names = p ? [p.name, p.slug, ...p.aliases].map((s) => s.toLowerCase()) : [];
  const webProject = p ? Prisma.sql` AND (lower(coalesce(te.props->>'project', '')) = ANY(${names}) OR te.path ILIKE ${`%${p.slug}%`})` : Prisma.empty;
  const webType = c.type === "form_submit" ? Prisma.sql`te.type = 'form_submit'` : Prisma.sql`te.type IN ('custom', 'conversion') AND te.name = ${c.type}`;
  return Prisma.sql`(
    (SELECT count(*) FROM "CustomerEvent" e WHERE e."customerId" = c.id AND e.type = ${c.type}${crmProject}${windowSql(Prisma.sql`e."occurredAt"`, c, x.now)})
    + (SELECT count(*) FROM (${VISITORS}) v JOIN "TrackSession" ts ON ts."siteId" = v.site AND ts."visitorId" = v.vid
         JOIN "TrackEvent" te ON te."sessionId" = ts.id WHERE ${webType}${webProject}${windowSql(Prisma.sql`te.ts`, c, x.now)})
  )`;
}

function condSql(c: Cond, x: Ctx): Prisma.Sql {
  const not = (s: Prisma.Sql, n?: boolean) => (n ? Prisma.sql`NOT (${s})` : s);
  switch (c.kind) {
    case "stage": return not(Prisma.sql`c.stage = ANY(${c.in})`, c.not);
    case "project": return not(Prisma.sql`${c.projectId} = ANY(c."projectIds")`, c.not);
    case "score": {
      const col = c.score === "intent" ? Prisma.sql`c."intentScore"` : c.score === "value" ? Prisma.sql`c."valueScore"` : c.score === "identity" ? Prisma.sql`c."identityScore"` : Prisma.sql`(c."nextProb" * 100)`;
      return c.op === ">=" ? Prisma.sql`${col} >= ${c.value}` : Prisma.sql`${col} <= ${c.value}`;
    }
    case "event": {
      const n = eventCount(c, x);
      if (c.not) return Prisma.sql`${n} = 0`;
      return c.op === "<=" ? Prisma.sql`${n} BETWEEN 1 AND ${c.count ?? 1}` : Prisma.sql`${n} >= ${c.count ?? 1}`;
    }
    case "visits": {
      const n = Prisma.sql`(SELECT count(*) FROM (${VISITORS}) v JOIN "TrackSession" ts ON ts."siteId" = v.site AND ts."visitorId" = v.vid WHERE ts."startedAt" >= ${T(c.days, x.now)})`;
      return c.op === ">=" ? Prisma.sql`${n} >= ${c.count}` : Prisma.sql`${n} <= ${c.count}`;
    }
    case "consent":
      return Prisma.sql`(SELECT r.status FROM "ConsentRecord" r WHERE r."customerId" = c.id AND r.purpose = ${c.purpose} ORDER BY r.at DESC LIMIT 1) = ${c.status}`;
    case "source": return not(Prisma.sql`EXISTS (SELECT 1 FROM "CustomerIdentifier" i WHERE i."customerId" = c.id AND i.source ILIKE ${`%${c.value}%`})`, c.not);
    case "contact":
      return c.has === "phone" ? Prisma.sql`c."phoneEnc" IS NOT NULL` : c.has === "email" ? Prisma.sql`c."emailEnc" IS NOT NULL` : Prisma.sql`(c."phoneEnc" IS NOT NULL OR c."emailEnc" IS NOT NULL)`;
    case "seen": {
      const col = c.field === "first" ? Prisma.sql`c."firstSeenAt"` : Prisma.sql`c."lastSeenAt"`;
      return c.within ? Prisma.sql`${col} >= ${T(c.days, x.now)}` : Prisma.sql`${col} < ${T(c.days, x.now)}`;
    }
    case "city": return Prisma.sql`lower(c.city) = ANY(${c.in.map((s) => s.toLowerCase())})`;
    case "budget": return c.op === ">=" ? Prisma.sql`c.budget >= ${c.value}` : Prisma.sql`c.budget <= ${c.value}`;
    case "model": {
      const v = Prisma.sql`(SELECT s.probability * 100 FROM "CustomerScore" s WHERE s."customerId" = c.id AND s.target = ${c.target})`;
      return c.op === ">=" ? Prisma.sql`${v} >= ${c.value}` : Prisma.sql`${v} <= ${c.value}`;
    }
    case "audience":
      return not(Prisma.sql`EXISTS (SELECT 1 FROM "AudienceMember" m WHERE m."audienceId" = ${c.audienceId} AND m."customerId" = c.id AND m."leftAt" IS NULL)`, c.not);
  }
}

export function ruleSql(g: Group, x: Ctx): Prisma.Sql {
  const parts = g.items.map((i) => (isGroup(i) ? Prisma.sql`(${ruleSql(i, x)})` : Prisma.sql`(${condSql(i, x)})`));
  const body = Prisma.join(parts, g.op === "and" ? " AND " : " OR ");
  // COALESCE: a NULL inside (a score with no value) must not make NOT (…) unknown.
  return g.not ? Prisma.sql`NOT COALESCE((${body}), false)` : body;
}

async function matchingIds(clientId: string, companyId: string | null, rule: Group, limit?: number): Promise<string[]> {
  const projects = await db.project.findMany({ where: { clientId }, select: { id: true, name: true, slug: true, aliases: true } });
  const where = ruleSql(rule, { projects, now: new Date() });
  const company = companyId ? Prisma.sql` AND c."companyId" = ${companyId}` : Prisma.empty;
  const lim = limit ? Prisma.sql` LIMIT ${limit}` : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string }[]>`SELECT c.id FROM "Customer" c WHERE c."clientId" = ${clientId} AND c."mergedIntoId" IS NULL${company} AND (${where})${lim}`;
  return rows.map((r) => r.id);
}

/** Live size while editing (and a few names to show). */
export async function previewRule(clientId: string, companyId: string | null, raw: unknown): Promise<{ size: number; sample: { id: string; name: string; stage: string }[] }> {
  const rule = parseRule(raw);
  const ids = await matchingIds(clientId, companyId, rule);
  const sample = await db.customer.findMany({ where: { id: { in: ids.slice(0, 200) } }, orderBy: { lastSeenAt: "desc" }, take: 8, select: { id: true, name: true, stage: true } });
  return { size: ids.length, sample };
}

/**
 * Re-evaluates an audience: people who now match enter (or re-enter), people who
 * no longer match leave (kept with leftAt, so performance and syncs can use it).
 */
export async function evaluateAudience(audienceId: string): Promise<{ entered: number; left: number; size: number }> {
  const a = await db.audience.findUniqueOrThrow({ where: { id: audienceId } });
  const ids = new Set(await matchingIds(a.clientId, a.companyId, parseRule(a.rule)));
  const current = await db.audienceMember.findMany({ where: { audienceId }, select: { customerId: true, leftAt: true } });
  const active = new Set(current.filter((m) => !m.leftAt).map((m) => m.customerId));
  const known = new Set(current.map((m) => m.customerId));
  const fresh = [...ids].filter((id) => !known.has(id));
  const back = [...ids].filter((id) => known.has(id) && !active.has(id));
  const gone = [...active].filter((id) => !ids.has(id));
  const now = new Date();
  for (let i = 0; i < fresh.length; i += 5000) await db.audienceMember.createMany({ data: fresh.slice(i, i + 5000).map((customerId) => ({ audienceId, customerId, enteredAt: now })), skipDuplicates: true });
  for (let i = 0; i < back.length; i += 5000) await db.audienceMember.updateMany({ where: { audienceId, customerId: { in: back.slice(i, i + 5000) } }, data: { leftAt: null, enteredAt: now } });
  for (let i = 0; i < gone.length; i += 5000) await db.audienceMember.updateMany({ where: { audienceId, customerId: { in: gone.slice(i, i + 5000) } }, data: { leftAt: now } });
  await db.audience.update({ where: { id: audienceId }, data: { size: ids.size, lastEvaluatedAt: now } });
  // People came or went: their ad-platform copies follow on the worker's next pass.
  if (fresh.length || back.length || gone.length) await db.audienceDestination.updateMany({ where: { audienceId, status: { not: "paused" } }, data: { nextSyncAt: now } });
  return { entered: fresh.length + back.length, left: gone.length, size: ids.size };
}

/**
 * Worker: active audiences not evaluated for `everyMin` minutes. Audiences that
 * use other audiences go after them, so suppression lists are fresh first.
 */
export async function evaluateDue(everyMin = 15, budgetMs = 20_000): Promise<number> {
  const started = Date.now();
  const due = await db.audience.findMany({
    where: { status: "active", OR: [{ lastEvaluatedAt: null }, { lastEvaluatedAt: { lt: new Date(Date.now() - everyMin * 60_000) } }] },
    orderBy: { lastEvaluatedAt: { sort: "asc", nulls: "first" } }, take: 50, select: { id: true, rule: true },
  });
  const refs = (r: unknown) => JSON.stringify(r).includes('"kind":"audience"');
  due.sort((a, b) => Number(refs(a.rule)) - Number(refs(b.rule)));
  let n = 0;
  for (const a of due) {
    if (Date.now() - started > budgetMs) break;
    await evaluateAudience(a.id).catch((e) => console.error("[audiences]", a.id, (e as Error).message));
    n++;
  }
  return n;
}
