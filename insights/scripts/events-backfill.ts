/**
 * One-off: copies website page views and events from Postgres to ClickHouse
 * (everything before ClickHouse started receiving them), then switches reports
 * to ClickHouse and stops writing click / page-view data to Postgres.
 *
 *   CLICKHOUSE_URL=http://user:pass@localhost:8123/insights npm run events:backfill
 *
 * Safe to run again: it skips sites already copied (marker per site) and the
 * cut-off makes sure nothing is copied twice. Postgres rows are kept; delete
 * them later with `npm run events:backfill -- --drop-postgres` once reports look right.
 */
import { db } from "@/lib/db";
import { chEvent, BACKFILLED_KEY, forgetMode, mode, SINCE_KEY } from "@/lib/events/store";
import { chTime, clickhouseUrl, command, insert, query } from "@/lib/events/clickhouse";

(async () => {
  if (!clickhouseUrl()) throw new Error("Set CLICKHOUSE_URL first.");
  await mode(); // records the cut-off if this is the first contact
  const since = new Date((await db.appSetting.findUniqueOrThrow({ where: { key: SINCE_KEY } })).valueEnc);
  console.log(`copying everything before ${since.toISOString()}`);
  const sites = await db.site.findMany({ select: { id: true, name: true } });
  for (const s of sites) {
    const marker = `events.clickhouse.site.${s.id}`;
    if (await db.appSetting.findUnique({ where: { key: marker } })) continue;
    // Anything this site already has in ClickHouse from before the cut-off came from an interrupted run: start the site again.
    const [{ n }] = await query<{ n: string }>(`SELECT count() AS n FROM track_pageviews WHERE site_id = {s:String} AND ts < {t:DateTime64(3)}`, { s: s.id, t: chTime(since) });
    if (Number(n)) for (const t of ["track_pageviews", "track_pageview_stats", "track_events"]) await command(`DELETE FROM ${t} WHERE site_id = {s:String} AND ts < {t:DateTime64(3)}`, { s: s.id, t: chTime(since) });
    let pv = 0, ev = 0, cursor: string | undefined;
    for (;;) {
      const rows: Awaited<ReturnType<typeof db.trackPageview.findMany>> = await db.trackPageview.findMany({ where: { siteId: s.id, ts: { lt: since } }, orderBy: { id: "asc" }, take: 20_000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!rows.length) break;
      await insert("track_pageviews", rows.map((r) => ({ site_id: r.siteId, session_id: r.sessionId, pv_key: r.pvKey, path: r.path, title: r.title, ts: chTime(r.ts), viewport_w: r.viewportW, viewport_h: r.viewportH, doc_h: r.docH, device: r.device })));
      await insert("track_pageview_stats", rows.filter((r) => r.activeSec || r.scrollPct).map((r) => ({ site_id: r.siteId, session_id: r.sessionId, pv_key: r.pvKey, active_sec: r.activeSec, scroll_pct: r.scrollPct, doc_h: r.docH, ts: chTime(r.ts) })));
      pv += rows.length; cursor = rows.at(-1)!.id;
    }
    cursor = undefined;
    for (;;) {
      const rows: Awaited<ReturnType<typeof db.trackEvent.findMany>> = await db.trackEvent.findMany({ where: { siteId: s.id, ts: { lt: since } }, orderBy: { id: "asc" }, take: 20_000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      if (!rows.length) break;
      await insert("track_events", rows.map((r) => chEvent({ ...r, props: (r.props ?? undefined) as never })));
      ev += rows.length; cursor = rows.at(-1)!.id;
    }
    await db.appSetting.create({ data: { key: marker, valueEnc: new Date().toISOString() } });
    console.log(`${s.name}: ${pv} page views, ${ev} events`);
  }
  await db.appSetting.upsert({ where: { key: BACKFILLED_KEY }, update: { valueEnc: new Date().toISOString() }, create: { key: BACKFILLED_KEY, valueEnc: new Date().toISOString() } });
  forgetMode();
  console.log("done — reports now read ClickHouse (restart the web and worker processes, or wait a minute).");
  if (process.argv.includes("--drop-postgres")) {
    // Business events stay in Postgres (audiences and models join them); clicks and page views go.
    const a = await db.trackEvent.deleteMany({ where: { type: { notIn: ["custom", "conversion", "form_submit", "consent"] } } });
    const b = await db.trackPageview.deleteMany({});
    console.log(`removed from Postgres: ${a.count} interaction events, ${b.count} page views`);
  }
  await db.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
