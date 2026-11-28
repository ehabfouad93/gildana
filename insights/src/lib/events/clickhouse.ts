import { createClient, type ClickHouseClient } from "@clickhouse/client";

/**
 * ClickHouse for the high-volume website data: page views (with their
 * time-on-page / scroll updates as separate rows) and every interaction event
 * (clicks with coordinates for heatmaps, form starts, custom events…).
 * Partitioned by month; rows expire after 25 months (workspace-specific
 * retention is applied by the nightly purge). Worker-safe.
 */

let client: ClickHouseClient | null = null;
let ready: Promise<void> | null = null;

export const clickhouseUrl = () => process.env.CLICKHOUSE_URL?.trim() || "";

export function ch(): ClickHouseClient {
  if (!client) {
    const u = new URL(clickhouseUrl());
    client = createClient({
      url: `${u.protocol}//${u.host}`, username: decodeURIComponent(u.username || "default"), password: decodeURIComponent(u.password || ""),
      database: u.pathname.replace(/^\//, "") || "default", request_timeout: 60_000, compression: { request: true, response: true },
      clickhouse_settings: { date_time_input_format: "best_effort", async_insert: 1, wait_for_async_insert: 1 },
    });
  }
  return client;
}

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS track_pageviews (
    site_id String, session_id String, pv_key String, path String, title String, ts DateTime64(3, 'UTC'),
    viewport_w UInt16, viewport_h UInt16, doc_h UInt32, device LowCardinality(String)
  ) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, path, ts) TTL toDateTime(ts) + INTERVAL 25 MONTH`,
  `CREATE TABLE IF NOT EXISTS track_pageview_stats (
    site_id String, session_id String, pv_key String, active_sec UInt32, scroll_pct UInt8, doc_h UInt32, ts DateTime64(3, 'UTC')
  ) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, session_id, pv_key) TTL toDateTime(ts) + INTERVAL 25 MONTH`,
  `CREATE TABLE IF NOT EXISTS track_events (
    site_id String, session_id String, path String, type LowCardinality(String), name String, value Nullable(Float64), ts DateTime64(3, 'UTC'),
    x_pct Nullable(Float32), y_px Nullable(Int32), doc_w Nullable(UInt32), doc_h Nullable(UInt32), selector String, text String,
    device LowCardinality(String), props String
  ) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, type, path, ts) TTL toDateTime(ts) + INTERVAL 25 MONTH`,
];

/** Creates the tables once per process. */
export function ensureSchema(): Promise<void> {
  ready ??= (async () => { for (const q of SCHEMA) await ch().command({ query: q }); })().catch((e) => { ready = null; throw e; });
  return ready;
}

export async function insert(table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  await ensureSchema();
  await ch().insert({ table, values: rows, format: "JSONEachRow" });
}

export async function query<T>(sql: string, params: Record<string, unknown> = {}): Promise<T[]> {
  await ensureSchema();
  const r = await ch().query({ query: sql, query_params: params, format: "JSONEachRow" });
  return r.json<T>();
}

export async function command(sql: string, params: Record<string, unknown> = {}) {
  await ensureSchema();
  await ch().command({ query: sql, query_params: params });
}

/** ClickHouse DateTime64 text, UTC. */
export const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
