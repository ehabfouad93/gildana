import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { chTime, clickhouseUrl, insert, query } from "./clickhouse";

/**
 * Where website page views and interaction events live.
 *
 * - "postgres": everything in Postgres (no CLICKHOUSE_URL).
 * - "dual": ClickHouse is configured but older events haven't been copied yet —
 *   new data goes to both, reports still read Postgres.
 * - "clickhouse": after `npm run events:backfill` — page views, clicks and
 *   other interactions go to ClickHouse only and reports read it.
 *
 * Business events (custom, conversion, form_submit, consent) are always also
 * written to Postgres: audiences, models and attribution join them with
 * customers in SQL, and they are a tiny share of the volume. Worker-safe.
 */

export type Mode = "postgres" | "dual" | "clickhouse";
export const SINCE_KEY = "events.clickhouse.since";
export const BACKFILLED_KEY = "events.clickhouse.backfilled";
const KEY_TYPES = new Set(["custom", "conversion", "form_submit", "consent"]);

let cached: { at: number; mode: Mode } | null = null;
export async function mode(): Promise<Mode> {
  if (!clickhouseUrl()) return "postgres";
  if (cached && Date.now() - cached.at < 60_000) return cached.mode;
  const [since, done] = await Promise.all([db.appSetting.findUnique({ where: { key: SINCE_KEY } }), db.appSetting.findUnique({ where: { key: BACKFILLED_KEY } })]);
  // First write to ClickHouse: remember when, so the backfill copies only what came before.
  if (!since) await db.appSetting.upsert({ where: { key: SINCE_KEY }, update: {}, create: { key: SINCE_KEY, valueEnc: new Date().toISOString() } });
  cached = { at: Date.now(), mode: done ? "clickhouse" : "dual" };
  return cached.mode;
}
export const forgetMode = () => { cached = null; };

export type Pageview = { siteId: string; sessionId: string; pvKey: string; path: string; title: string; ts: Date; viewportW: number; viewportH: number; docH: number; device: string };
export type Leave = { siteId: string; sessionId: string; pvKey: string; activeSec: number; scrollPct: number; docH?: number; ts: Date };
export type Event = Prisma.TrackEventCreateManyInput;

export async function writePageviews(rows: Pageview[]) {
  if (!rows.length) return;
  const m = await mode();
  if (m !== "clickhouse") await db.trackPageview.createMany({ data: rows });
  if (m !== "postgres") await insert("track_pageviews", rows.map((r) => ({ site_id: r.siteId, session_id: r.sessionId, pv_key: r.pvKey, path: r.path, title: r.title, ts: chTime(r.ts), viewport_w: r.viewportW, viewport_h: r.viewportH, doc_h: r.docH, device: r.device })));
}

export async function writeLeaves(rows: Leave[]) {
  if (!rows.length) return;
  const m = await mode();
  if (m !== "clickhouse") for (const r of rows) await db.trackPageview.updateMany({ where: { sessionId: r.sessionId, pvKey: r.pvKey }, data: { activeSec: r.activeSec, scrollPct: r.scrollPct, ...(r.docH ? { docH: r.docH } : {}) } });
  if (m !== "postgres") await insert("track_pageview_stats", rows.map((r) => ({ site_id: r.siteId, session_id: r.sessionId, pv_key: r.pvKey, active_sec: r.activeSec, scroll_pct: r.scrollPct, doc_h: r.docH ?? 0, ts: chTime(r.ts) })));
}

export async function writeEvents(rows: Event[]) {
  if (!rows.length) return;
  const m = await mode();
  const pg = m === "clickhouse" ? rows.filter((r) => KEY_TYPES.has(r.type)) : rows;
  if (pg.length) await db.trackEvent.createMany({ data: pg });
  if (m !== "postgres") await insert("track_events", rows.map(chEvent));
}

export const chEvent = (r: Event) => ({
  site_id: r.siteId, session_id: r.sessionId, path: r.path, type: r.type, name: r.name ?? "", value: r.value ?? null, ts: chTime(new Date(r.ts as Date)),
  x_pct: r.xPct ?? null, y_px: r.yPx ?? null, doc_w: r.docW ?? null, doc_h: r.docH ?? null, selector: r.selector ?? "", text: r.text ?? "", device: r.device ?? "desktop",
  props: r.props == null ? "" : JSON.stringify(r.props),
});

// ───────── reads (same answers from either store) ─────────

type R = { from: Date; to: Date }; // to is exclusive

/**
 * `ids` limits a read to those sessions (a segment such as "Paid social");
 * an empty list means no sessions, so nothing is returned.
 */
const chIds = (ids: string[] | undefined, col = "session_id") => (ids ? ` AND ${col} IN {ids:Array(String)}` : "");
const pgIds = (ids: string[] | undefined) => (ids ? Prisma.sql` AND "sessionId" = ANY(${ids})` : Prisma.empty);

export async function pageStats(siteId: string, r: R, ids?: string[]): Promise<{ path: string; title: string; views: number; sessions: number; avgTime: number; avgScroll: number }[]> {
  if (ids && !ids.length) return [];
  if ((await mode()) === "clickhouse") {
    const rows = await query<{ path: string; title: string; views: string; sessions: string; avgTime: number; avgScroll: number }>(
      `SELECT p.path AS path, any(p.title) AS title, count() AS views, uniqExact(p.session_id) AS sessions, avg(ifNull(s.a, 0)) AS avgTime, avg(ifNull(s.sc, 0)) AS avgScroll
       FROM track_pageviews p
       LEFT JOIN (SELECT session_id, pv_key, max(active_sec) AS a, max(scroll_pct) AS sc FROM track_pageview_stats WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} - INTERVAL 1 DAY${chIds(ids)} GROUP BY session_id, pv_key) s
         ON s.session_id = p.session_id AND s.pv_key = p.pv_key
       WHERE p.site_id = {site:String} AND p.ts >= {from:DateTime64(3)} AND p.ts < {to:DateTime64(3)}${chIds(ids, "p.session_id")}
       GROUP BY p.path ORDER BY views DESC LIMIT 200`,
      { site: siteId, from: chTime(r.from), to: chTime(r.to), ...(ids ? { ids } : {}) });
    return rows.map((x) => ({ path: x.path, title: x.title, views: Number(x.views), sessions: Number(x.sessions), avgTime: Number(x.avgTime), avgScroll: Number(x.avgScroll) }));
  }
  return db.$queryRaw`
    SELECT path, MAX(title) AS title, COUNT(*)::int AS views, COUNT(DISTINCT "sessionId")::int AS sessions, AVG("activeSec")::float AS "avgTime", AVG("scrollPct")::float AS "avgScroll"
    FROM "TrackPageview" WHERE "siteId" = ${siteId} AND ts >= ${r.from} AND ts < ${r.to}${pgIds(ids)} GROUP BY path ORDER BY views DESC LIMIT 200`;
}

export async function realtimePages(siteId: string, since: Date): Promise<{ path: string; n: number }[]> {
  if ((await mode()) === "clickhouse")
    return (await query<{ path: string; n: string }>(`SELECT path, count() AS n FROM track_pageviews WHERE site_id = {site:String} AND ts >= {since:DateTime64(3)} GROUP BY path ORDER BY n DESC LIMIT 10`, { site: siteId, since: chTime(since) })).map((x) => ({ path: x.path, n: Number(x.n) }));
  return db.$queryRaw`SELECT path, COUNT(*)::int AS n FROM "TrackPageview" WHERE "siteId" = ${siteId} AND ts >= ${since} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`;
}

export async function eventCounts(siteId: string, r: R, ids?: string[]): Promise<{ type: string; name: string; n: number; sessions: number }[]> {
  if (ids && !ids.length) return [];
  if ((await mode()) === "clickhouse")
    return (await query<{ type: string; name: string; n: string; sessions: string }>(
      `SELECT type, name, count() AS n, uniqExact(session_id) AS sessions FROM track_events WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)}${chIds(ids)} GROUP BY type, name ORDER BY n DESC LIMIT 100`,
      { site: siteId, from: chTime(r.from), to: chTime(r.to), ...(ids ? { ids } : {}) })).map((x) => ({ type: x.type, name: x.name, n: Number(x.n), sessions: Number(x.sessions) }));
  return db.$queryRaw`SELECT type, name, COUNT(*)::int AS n, COUNT(DISTINCT "sessionId")::int AS sessions FROM "TrackEvent" WHERE "siteId" = ${siteId} AND ts >= ${r.from} AND ts < ${r.to}${pgIds(ids)} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 100`;
}

/** Page views on any of the path prefixes, oldest first (for funnels). */
export async function funnelViews(siteId: string, r: R, prefixes: string[], ids?: string[]): Promise<{ sessionId: string; path: string }[]> {
  if (ids && !ids.length) return [];
  if ((await mode()) === "clickhouse")
    return (await query<{ sessionId: string; path: string }>(
      `SELECT session_id AS sessionId, path FROM track_pageviews WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)}
         AND arrayExists(p -> startsWith(path, p), {prefixes:Array(String)})${chIds(ids)} ORDER BY ts LIMIT 2000000`,
      { site: siteId, from: chTime(r.from), to: chTime(r.to), prefixes, ...(ids ? { ids } : {}) }));
  return db.trackPageview.findMany({ where: { siteId, ts: { gte: r.from, lt: r.to }, OR: prefixes.map((s) => ({ path: { startsWith: s } })), ...(ids ? { sessionId: { in: ids } } : {}) }, select: { sessionId: true, path: true }, orderBy: { ts: "asc" }, take: 200_000 });
}

/** Sessions that viewed a page (exact path) or had an event of these types (and name, when given). */
export async function sessionIdsWith(siteId: string, r: R, o: { path?: string; types?: string[]; name?: string }, limit = 50_000): Promise<string[]> {
  const ch = (await mode()) === "clickhouse";
  if (o.path != null) {
    if (ch) return (await query<{ s: string }>(`SELECT DISTINCT session_id AS s FROM track_pageviews WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} AND path = {path:String} LIMIT ${limit}`,
      { site: siteId, from: chTime(r.from), to: chTime(r.to), path: o.path })).map((x) => x.s);
    return (await db.trackPageview.findMany({ where: { siteId, ts: { gte: r.from, lt: r.to }, path: o.path }, select: { sessionId: true }, distinct: ["sessionId"], take: limit })).map((x) => x.sessionId);
  }
  const types = o.types ?? [];
  if (ch) return (await query<{ s: string }>(`SELECT DISTINCT session_id AS s FROM track_events WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} AND type IN {types:Array(String)}${o.name != null ? " AND name = {name:String}" : ""} LIMIT ${limit}`,
    { site: siteId, from: chTime(r.from), to: chTime(r.to), types, ...(o.name != null ? { name: o.name } : {}) })).map((x) => x.s);
  return (await db.trackEvent.findMany({ where: { siteId, ts: { gte: r.from, lt: r.to }, type: { in: types }, ...(o.name != null ? { name: o.name } : {}) }, select: { sessionId: true }, distinct: ["sessionId"], take: limit })).map((x) => x.sessionId);
}

/** One session's page views and interactions, oldest first. */
export async function sessionJourney(siteId: string, sessionId: string): Promise<{
  views: { ts: Date; path: string; title: string; activeSec: number; scrollPct: number }[];
  events: { ts: Date; type: string; name: string; text: string; selector: string; value: number | null }[];
}> {
  if ((await mode()) === "clickhouse") {
    const p = { site: siteId, s: sessionId };
    const [views, events] = await Promise.all([
      query<{ ts: string; path: string; title: string; a: number; sc: number }>(
        `SELECT p.ts AS ts, p.path AS path, p.title AS title, ifNull(s.a, 0) AS a, ifNull(s.sc, 0) AS sc FROM track_pageviews p
         LEFT JOIN (SELECT pv_key, max(active_sec) AS a, max(scroll_pct) AS sc FROM track_pageview_stats WHERE site_id = {site:String} AND session_id = {s:String} GROUP BY pv_key) s ON s.pv_key = p.pv_key
         WHERE p.site_id = {site:String} AND p.session_id = {s:String} ORDER BY p.ts LIMIT 1000`, p),
      query<{ ts: string; type: string; name: string; text: string; selector: string; value: number | null }>(
        `SELECT ts, type, name, text, selector, value FROM track_events WHERE site_id = {site:String} AND session_id = {s:String} ORDER BY ts LIMIT 1000`, p),
    ]);
    const d = (t: string) => new Date(t.replace(" ", "T") + "Z");
    return { views: views.map((v) => ({ ts: d(v.ts), path: v.path, title: v.title, activeSec: Number(v.a), scrollPct: Number(v.sc) })), events: events.map((e) => ({ ...e, ts: d(e.ts), value: e.value == null ? null : Number(e.value) })) };
  }
  const [views, events] = await Promise.all([
    db.trackPageview.findMany({ where: { sessionId }, orderBy: { ts: "asc" }, take: 1000, select: { ts: true, path: true, title: true, activeSec: true, scrollPct: true } }),
    db.trackEvent.findMany({ where: { sessionId }, orderBy: { ts: "asc" }, take: 1000, select: { ts: true, type: true, name: true, text: true, selector: true, value: true } }),
  ]);
  return { views, events };
}

export async function heatPoints(siteId: string, path: string, device: string, r: R, kind: string): Promise<{ xPct: number | null; yPx: number | null; docH: number | null }[]> {
  if ((await mode()) === "clickhouse")
    return (await query<{ xPct: number; yPx: number; docH: number | null }>(
      `SELECT x_pct AS xPct, y_px AS yPx, doc_h AS docH FROM track_events WHERE site_id = {site:String} AND type = {kind:String} AND path = {path:String} AND device = {device:String}
         AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} AND x_pct IS NOT NULL AND y_px IS NOT NULL LIMIT 50000`,
      { site: siteId, kind, path, device, from: chTime(r.from), to: chTime(r.to) }));
  return db.trackEvent.findMany({ where: { siteId, path, type: kind, device, ts: { gte: r.from, lt: r.to }, xPct: { not: null }, yPx: { not: null } }, select: { xPct: true, yPx: true, docH: true }, take: 50_000 });
}

/** Page views per 5% scroll band, plus the typical page height and time on page. */
export async function scrollData(siteId: string, path: string, device: string, r: R): Promise<{ buckets: { b: number; n: number }[]; docH: number; views: number; avgTime: number }> {
  if ((await mode()) === "clickhouse") {
    const base = `FROM track_pageviews p LEFT JOIN (SELECT session_id, pv_key, max(active_sec) AS a, max(scroll_pct) AS sc, max(doc_h) AS dh FROM track_pageview_stats WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} - INTERVAL 1 DAY GROUP BY session_id, pv_key) s
      ON s.session_id = p.session_id AND s.pv_key = p.pv_key WHERE p.site_id = {site:String} AND p.path = {path:String} AND p.device = {device:String} AND p.ts >= {from:DateTime64(3)} AND p.ts < {to:DateTime64(3)}`;
    const params = { site: siteId, path, device, from: chTime(r.from), to: chTime(r.to) };
    const [buckets, dims] = await Promise.all([
      query<{ b: number; n: string }>(`SELECT least(100, intDiv(ifNull(s.sc, 0), 5) * 5) AS b, count() AS n ${base} GROUP BY b`, params),
      query<{ docH: number; views: string; avgTime: number }>(`SELECT toUInt32(quantile(0.5)(greatest(p.doc_h, ifNull(s.dh, 0)))) AS docH, count() AS views, avg(ifNull(s.a, 0)) AS avgTime ${base} AND greatest(p.doc_h, ifNull(s.dh, 0)) > 0`, params),
    ]);
    return { buckets: buckets.map((x) => ({ b: Number(x.b), n: Number(x.n) })), docH: Number(dims[0]?.docH ?? 0), views: Number(dims[0]?.views ?? 0), avgTime: Number(dims[0]?.avgTime ?? 0) };
  }
  const buckets = await db.$queryRaw<{ b: number; n: number }[]>`
    SELECT LEAST(100, ("scrollPct" / 5) * 5)::int AS b, COUNT(*)::int AS n FROM "TrackPageview"
    WHERE "siteId" = ${siteId} AND path = ${path} AND device = ${device} AND ts >= ${r.from} AND ts < ${r.to} GROUP BY 1`;
  const [dims] = await db.$queryRaw<{ docH: number | null; views: number; avgTime: number | null }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY "docH")::int AS "docH", COUNT(*)::int AS views, AVG("activeSec")::float AS "avgTime"
    FROM "TrackPageview" WHERE "siteId" = ${siteId} AND path = ${path} AND device = ${device} AND ts >= ${r.from} AND ts < ${r.to} AND "docH" > 0`;
  return { buckets, docH: dims?.docH ?? 0, views: dims?.views ?? 0, avgTime: dims?.avgTime ?? 0 };
}

export async function clickedElements(siteId: string, path: string, device: string, r: R): Promise<{ selector: string; text: string; clicks: number; rage: number; dead: number; sessions: number }[]> {
  if ((await mode()) === "clickhouse")
    return (await query<any>(
      `SELECT selector, any(text) AS text, countIf(type = 'click') AS clicks, countIf(type = 'rage_click') AS rage, countIf(type = 'dead_click') AS dead, uniqExact(session_id) AS sessions
       FROM track_events WHERE site_id = {site:String} AND path = {path:String} AND device = {device:String} AND type IN ('click', 'rage_click', 'dead_click')
         AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} AND selector != '' GROUP BY selector ORDER BY clicks DESC LIMIT 50`,
      { site: siteId, path, device, from: chTime(r.from), to: chTime(r.to) })).map((x) => ({ selector: x.selector, text: x.text, clicks: Number(x.clicks), rage: Number(x.rage), dead: Number(x.dead), sessions: Number(x.sessions) }));
  return db.$queryRaw`
    SELECT selector, MAX(text) AS text, COUNT(*) FILTER (WHERE type = 'click')::int AS clicks, COUNT(*) FILTER (WHERE type = 'rage_click')::int AS rage,
           COUNT(*) FILTER (WHERE type = 'dead_click')::int AS dead, COUNT(DISTINCT "sessionId")::int AS sessions
    FROM "TrackEvent" WHERE "siteId" = ${siteId} AND path = ${path} AND device = ${device} AND type IN ('click', 'rage_click', 'dead_click')
      AND ts >= ${r.from} AND ts < ${r.to} AND selector <> '' GROUP BY 1 ORDER BY 3 DESC LIMIT 50`;
}

export async function heatPaths(siteId: string, r: R): Promise<{ path: string; views: number }[]> {
  if ((await mode()) === "clickhouse")
    return (await query<{ path: string; views: string }>(`SELECT path, count() AS views FROM track_pageviews WHERE site_id = {site:String} AND ts >= {from:DateTime64(3)} AND ts < {to:DateTime64(3)} GROUP BY path ORDER BY views DESC LIMIT 50`,
      { site: siteId, from: chTime(r.from), to: chTime(r.to) })).map((x) => ({ path: x.path, views: Number(x.views) }));
  return db.$queryRaw`SELECT path, COUNT(*)::int AS views FROM "TrackPageview" WHERE "siteId" = ${siteId} AND ts >= ${r.from} AND ts < ${r.to} GROUP BY 1 ORDER BY 2 DESC LIMIT 50`;
}


// ───────── deletion and retention ─────────

/**
 * Removes a site's website events — all of them, those before `before`, or one
 * visitor's (by their session ids) — from every store in use.
 */
export async function purge(siteId: string, o: { before?: Date; sessionIds?: string[] } = {}) {
  const m = await mode();
  if (m !== "postgres") {
    const { command } = await import("./clickhouse");
    const cond = [`site_id = {site:String}`, ...(o.before ? ["ts < {before:DateTime64(3)}"] : []), ...(o.sessionIds ? ["session_id IN {sessions:Array(String)}"] : [])].join(" AND ");
    const params = { site: siteId, ...(o.before ? { before: chTime(o.before) } : {}), ...(o.sessionIds ? { sessions: o.sessionIds } : {}) };
    for (const t of ["track_pageviews", "track_pageview_stats", "track_events"]) await command(`DELETE FROM ${t} WHERE ${cond}`, params);
  }
  const where = { siteId, ...(o.before ? { ts: { lt: o.before } } : {}), ...(o.sessionIds ? { sessionId: { in: o.sessionIds } } : {}) };
  await db.trackEvent.deleteMany({ where });
  await db.trackPageview.deleteMany({ where });
}
