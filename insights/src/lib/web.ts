import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import * as store from "@/lib/events/store";
import { toDate, type Range } from "@/lib/dates";
import { convert, fxTable } from "@/lib/fx";

/**
 * Website analytics reads. A session is "engaged" (GA4's definition) when it
 * lasted 10s+, viewed 2+ pages or converted; bounce rate is the rest.
 */

/** A site of the client — and, for a user limited to some companies, of one of those. */
export async function siteForClient(clientId: string, siteId: string, companyIds: string[] | null = null) {
  return db.site.findFirst({ where: { id: siteId, company: { clientId }, ...(companyIds ? { companyId: { in: companyIds } } : {}) }, include: { company: true, goals: true } });
}

const end = (r: Range) => new Date(toDate(r.to).getTime() + 86_400_000);
const ENGAGED = Prisma.sql`("durationSec" >= 10 OR pageviews >= 2 OR converted)`;

export type WebTotals = { users: number; newUsers: number; sessions: number; pageviews: number; engaged: number; conversions: number; duration: number; bounceRate: number | null; convRate: number | null; avgDuration: number | null; pagesPerSession: number | null };

function finish(r: { users: number; newUsers: number; sessions: number; pageviews: number; engaged: number; conversions: number; duration: number }): WebTotals {
  const s = r.sessions || 0;
  return {
    ...r,
    bounceRate: s ? ((s - r.engaged) / s) * 100 : null,
    convRate: s ? (r.conversions / s) * 100 : null,
    avgDuration: s ? r.duration / s : null,
    pagesPerSession: s ? r.pageviews / s : null,
  };
}

export async function webTotals(siteId: string, r: Range, seg?: Segment | null): Promise<WebTotals> {
  const [row] = await db.$queryRaw<any[]>`
    SELECT COUNT(DISTINCT "visitorId")::int AS users, COUNT(DISTINCT "visitorId") FILTER (WHERE "isNew")::int AS "newUsers",
           COUNT(*)::int AS sessions, COALESCE(SUM(pageviews), 0)::int AS pageviews, COUNT(*) FILTER (WHERE ${ENGAGED})::int AS engaged,
           COUNT(*) FILTER (WHERE converted)::int AS conversions, COALESCE(SUM("durationSec"), 0)::int AS duration
    FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)}`;
  return finish(row);
}

export async function webDaily(siteId: string, r: Range, seg?: Segment | null) {
  return db.$queryRaw<{ day: string; users: number; sessions: number; conversions: number; pageviews: number }[]>`
    SELECT to_char(date_trunc('day', "startedAt"), 'YYYY-MM-DD') AS day, COUNT(DISTINCT "visitorId")::int AS users, COUNT(*)::int AS sessions,
           COUNT(*) FILTER (WHERE converted)::int AS conversions, COALESCE(SUM(pageviews), 0)::int AS pageviews
    FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)}
    GROUP BY 1 ORDER BY 1`;
}

const DIMS = {
  channel: Prisma.sql`channel`, source: Prisma.sql`COALESCE(NULLIF("utmSource", ''), NULLIF("refHost", ''), '(direct)')`,
  medium: Prisma.sql`COALESCE(NULLIF("utmMedium", ''), CASE WHEN "refHost" <> '' THEN 'referral' ELSE '(none)' END)`,
  campaign: Prisma.sql`COALESCE(NULLIF("utmCampaign", ''), '(not set)')`, referrer: Prisma.sql`COALESCE(NULLIF("refHost", ''), '(direct)')`,
  country: Prisma.sql`COALESCE(NULLIF(country, ''), '(unknown)')`, city: Prisma.sql`COALESCE(NULLIF(city, ''), '(unknown)')`,
  device: Prisma.sql`device`, browser: Prisma.sql`browser`, os: Prisma.sql`os`, landing: Prisma.sql`"landingPath"`, exit: Prisma.sql`"exitPath"`,
  visitor: Prisma.sql`CASE WHEN "isNew" THEN 'New' ELSE 'Returning' END`, hour: Prisma.sql`to_char("startedAt", 'HH24')`,
} as const;
export type WebDim = keyof typeof DIMS;
export const WEB_DIMS = Object.keys(DIMS) as WebDim[];
export const WEB_DIM_LABEL: Record<WebDim, string> = {
  channel: "Channel", source: "Source", medium: "Medium", campaign: "Campaign", referrer: "Referrer", country: "Country", city: "City",
  device: "Device", browser: "Browser", os: "OS", landing: "Landing page", exit: "Exit page", visitor: "New vs returning", hour: "Hour (UTC)",
};

/**
 * A slice of the traffic — one or more conditions, e.g. channel = "Paid social"
 * and source = "instagram". Every report can be limited to it. In URLs it is
 * `dim:value` pairs joined by "~" (values URI-encoded).
 */
export type SegmentPart = { dim: WebDim; value: string };
export type Segment = SegmentPart[];
export function parseSegment(v: string | undefined): Segment {
  const out: Segment = [];
  for (const part of (v ?? "").split("~")) {
    const i = part.indexOf(":");
    if (i < 1) continue;
    const dim = part.slice(0, i) as WebDim;
    let value = part.slice(i + 1);
    try { value = decodeURIComponent(value); } catch { /* keep as is */ }
    if (dim in DIMS && !out.some((x) => x.dim === dim)) out.push({ dim, value });
  }
  return out.slice(0, 5);
}
export const segmentParam = (s: Segment) => s.map((x) => `${x.dim}:${encodeURIComponent(x.value).replace(/~/g, "%7E")}`).join("~") || undefined;
/** The segment with `dim` set to `value` (replacing any earlier condition on that dimension). */
export const withPart = (s: Segment, dim: WebDim, value: string): Segment => [...s.filter((x) => x.dim !== dim), { dim, value }];
const segSql = (seg?: Segment | null) => (seg?.length ? Prisma.join(seg.map((x) => Prisma.sql`AND ${DIMS[x.dim]} = ${x.value}`), " ") : Prisma.empty);

/** The segment's session ids (for the page-view and event stores); undefined = no segment. */
async function segmentIds(siteId: string, r: Range, seg?: Segment | null): Promise<string[] | undefined> {
  if (!seg?.length) return undefined;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)}
    ORDER BY "startedAt" DESC LIMIT 50000`;
  return rows.map((x) => x.id);
}

export async function webBy(siteId: string, r: Range, dim: WebDim, limit = 100, seg?: Segment | null) {
  const rows = await db.$queryRaw<any[]>`
    SELECT ${DIMS[dim]} AS key, COUNT(DISTINCT "visitorId")::int AS users, COUNT(*)::int AS sessions, COALESCE(SUM(pageviews), 0)::int AS pageviews,
           COUNT(*) FILTER (WHERE ${ENGAGED})::int AS engaged, COUNT(*) FILTER (WHERE converted)::int AS conversions, COALESCE(SUM("durationSec"), 0)::int AS duration
    FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)}
    GROUP BY 1 ORDER BY sessions DESC LIMIT ${limit}`;
  return rows.map((x) => ({ key: String(x.key), ...finish({ ...x, newUsers: 0 }) }));
}

export async function webPages(siteId: string, r: Range, seg?: Segment | null) {
  const ids = await segmentIds(siteId, r, seg);
  const [pv, s] = await Promise.all([
    store.pageStats(siteId, { from: toDate(r.from), to: end(r) }, ids),
    db.$queryRaw<{ path: string; n: number; k: string }[]>`
      SELECT "landingPath" AS path, COUNT(*)::int AS n, 'in' AS k FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)} GROUP BY 1
      UNION ALL
      SELECT "exitPath", COUNT(*)::int, 'out' FROM "TrackSession" WHERE "siteId" = ${siteId} AND "startedAt" >= ${toDate(r.from)} AND "startedAt" < ${end(r)} ${segSql(seg)} GROUP BY 1`,
  ]);
  const n = (path: string, k: string) => s.find((x) => x.path === path && x.k === k)?.n ?? 0;
  return pv.map((x) => ({ ...x, entrances: n(x.path, "in"), exits: n(x.path, "out") }));
}

export async function webRealtime(siteId: string) {
  const since = new Date(Date.now() - 5 * 60_000);
  const [active, pages] = await Promise.all([db.trackSession.count({ where: { siteId, lastSeenAt: { gte: since } } }), store.realtimePages(siteId, since)]);
  return { active, pages };
}

export async function webEvents(siteId: string, r: Range, seg?: Segment | null) {
  return store.eventCounts(siteId, { from: toDate(r.from), to: end(r) }, await segmentIds(siteId, r, seg));
}

/** Sessions that hit step 1, then step 2 later in the same session, and so on. Steps are path prefixes. */
export async function webFunnel(siteId: string, r: Range, steps: string[], seg?: Segment | null) {
  if (!steps.length) return [];
  const views = await store.funnelViews(siteId, { from: toDate(r.from), to: end(r) }, steps, await segmentIds(siteId, r, seg));
  const bySession = new Map<string, string[]>();
  for (const v of views) bySession.set(v.sessionId, [...(bySession.get(v.sessionId) ?? []), v.path]);
  const counts = steps.map(() => 0);
  for (const paths of bySession.values()) {
    let k = 0;
    for (const p of paths) if (k < steps.length && p.startsWith(steps[k])) k++;
    for (let i = 0; i < k; i++) counts[i]++;
  }
  return steps.map((s, i) => ({ step: s, sessions: counts[i], rate: i === 0 ? 100 : counts[0] ? (counts[i] / counts[0]) * 100 : 0, drop: i === 0 ? 0 : counts[i - 1] ? ((counts[i - 1] - counts[i]) / counts[i - 1]) * 100 : 0 }));
}

// ───────── sessions behind a number ─────────

export const SESSION_FILTERS = {
  all: "All sessions", engaged: "Engaged", bounced: "Bounced", converted: "Converted", new: "New visitors", returning: "Returning visitors",
  replay: "With replay", frustrated: "Rage or dead clicks",
} as const;
export type SessionFilter = keyof typeof SESSION_FILTERS;
/** "Did something" filters: viewed a page, or had an event (type, optionally with a name). */
export type SessionAction = { path: string } | { type: string; name?: string };
export function parseAction(v: string | undefined): SessionAction | null {
  if (!v) return null;
  if (v.startsWith("page:")) return { path: v.slice(5) };
  if (v.startsWith("event:")) { const [type, ...name] = v.slice(6).split("|"); return type ? { type, ...(name.length ? { name: name.join("|") } : {}) } : null; }
  return null;
}
export const actionParam = (a: SessionAction) => ("path" in a ? `page:${a.path}` : `event:${a.type}${a.name != null ? `|${a.name}` : ""}`);
export const actionLabel = (a: SessionAction) => ("path" in a ? `viewed ${a.path}` : `${a.type.replace(/_/g, " ")}${a.name ? ` “${a.name}”` : ""}`);

const FILTER_SQL: Record<SessionFilter, Prisma.Sql> = {
  all: Prisma.empty, engaged: Prisma.sql`AND ${ENGAGED}`, bounced: Prisma.sql`AND NOT ${ENGAGED}`, converted: Prisma.sql`AND converted`,
  new: Prisma.sql`AND "isNew"`, returning: Prisma.sql`AND NOT "isNew"`, replay: Prisma.sql`AND "hasReplay"`, frustrated: Prisma.empty,
};

export type SessionRow = {
  id: string; visitorId: string; isNew: boolean; startedAt: Date; landingPath: string; exitPath: string; refHost: string; utmSource: string; utmMedium: string; utmCampaign: string;
  channel: string; device: string; browser: string; os: string; country: string; city: string; pageviews: number; events: number; durationSec: number; maxScroll: number; converted: boolean; hasReplay: boolean;
};

/** The sessions behind a number in the reports: a segment, a filter (engaged, converted…) and/or something they did. Newest first. */
export async function webSessions(siteId: string, r: Range, o: { seg?: Segment | null; filter?: SessionFilter; action?: SessionAction | null }, limit = 500): Promise<{ total: number; rows: SessionRow[] }> {
  const f = o.filter ?? "all";
  const rr = { from: toDate(r.from), to: end(r) };
  let ids: string[] | null = null;
  if (f === "frustrated") ids = await store.sessionIdsWith(siteId, rr, { types: ["rage_click", "dead_click"] });
  if (o.action) {
    const got = await store.sessionIdsWith(siteId, rr, "path" in o.action ? { path: o.action.path } : { types: [o.action.type], name: o.action.name });
    ids = ids ? got.filter((x) => ids!.includes(x)) : got;
  }
  if (ids && !ids.length) return { total: 0, rows: [] };
  const where = Prisma.sql`"siteId" = ${siteId} AND "startedAt" >= ${rr.from} AND "startedAt" < ${rr.to} ${segSql(o.seg)} ${FILTER_SQL[f]} ${ids ? Prisma.sql`AND id = ANY(${ids})` : Prisma.empty}`;
  const [count, rows] = await Promise.all([
    db.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM "TrackSession" WHERE ${where}`,
    db.$queryRaw<SessionRow[]>`
      SELECT id, "visitorId", "isNew", "startedAt", "landingPath", "exitPath", "refHost", "utmSource", "utmMedium", "utmCampaign", channel, device, browser, os, country, city,
             pageviews, events, "durationSec", "maxScroll", converted, "hasReplay"
      FROM "TrackSession" WHERE ${where} ORDER BY "startedAt" DESC LIMIT ${limit}`,
  ]);
  return { total: count[0]?.n ?? 0, rows };
}

/**
 * Ad campaigns ↔ site behaviour. Sessions are matched to a campaign by
 * utm_campaign (campaign name or id); spend comes from the ads warehouse, so
 * this is the real cost per engaged visit and per site conversion.
 */
export async function webAdsJoin(siteId: string, companyId: string, r: Range, currency: string) {
  const rows = await webBy(siteId, r, "campaign", 500);
  const campaigns = await db.campaign.findMany({
    where: { account: { companyId, enabled: true } }, select: { id: true, name: true, externalId: true, platform: true, account: { select: { currency: true } } },
  });
  const byKey = new Map<string, (typeof campaigns)[number]>();
  for (const c of campaigns) { byKey.set(c.name.toLowerCase(), c); byKey.set(c.externalId.toLowerCase(), c); }
  const matched = rows.map((x) => ({ ...x, campaign: byKey.get(x.key.toLowerCase()) ?? null }));
  const ids = matched.flatMap((m) => (m.campaign ? [m.campaign.id] : []));
  const spend = ids.length ? await db.statDaily.groupBy({ by: ["entityId"], where: { level: "CAMPAIGN", entityId: { in: ids }, date: { gte: toDate(r.from), lte: toDate(r.to) } }, _sum: { spend: true, clicks: true } }) : [];
  const fx = await fxTable();
  const sp = new Map(spend.map((s) => [s.entityId, s]));
  return matched.map((m) => {
    const s = m.campaign ? sp.get(m.campaign.id) : undefined;
    const cost = s ? convert(Number(s._sum.spend ?? 0), m.campaign!.account.currency, currency, fx) : null;
    return {
      utm: m.key, campaignId: m.campaign?.id ?? null, platform: m.campaign?.platform ?? null, sessions: m.sessions, engaged: m.engaged, bounceRate: m.bounceRate,
      avgDuration: m.avgDuration, conversions: m.conversions, adClicks: s ? Number(s._sum.clicks ?? 0) : null, spend: cost,
      costPerSession: cost != null && m.sessions ? cost / m.sessions : null, costPerConversion: cost != null && m.conversions ? cost / m.conversions : null,
      clickToSession: s && Number(s._sum.clicks) ? (m.sessions / Number(s._sum.clicks)) * 100 : null,
    };
  });
}

// ───────── heatmaps ─────────

export type HeatKind = "click" | "rage_click" | "dead_click";

export async function heatPoints(siteId: string, path: string, device: string, r: Range, kind: HeatKind) {
  return store.heatPoints(siteId, path, device, { from: toDate(r.from), to: end(r) }, kind);
}

/** Share of page views that reached each 5% of page depth. */
export async function scrollReach(siteId: string, path: string, device: string, r: Range) {
  const d = await store.scrollData(siteId, path, device, { from: toDate(r.from), to: end(r) });
  const total = d.buckets.reduce((a, x) => a + x.n, 0);
  const out: { depth: number; pct: number }[] = [];
  for (let dep = 0; dep <= 100; dep += 5) out.push({ depth: dep, pct: total ? (d.buckets.filter((x) => x.b >= dep).reduce((a, x) => a + x.n, 0) / total) * 100 : 0 });
  return { reach: out, docH: d.docH, views: d.views, avgTime: d.avgTime };
}

export async function clickedElements(siteId: string, path: string, device: string, r: Range) {
  return store.clickedElements(siteId, path, device, { from: toDate(r.from), to: end(r) });
}

export async function heatPaths(siteId: string, r: Range) {
  return store.heatPaths(siteId, { from: toDate(r.from), to: end(r) });
}
