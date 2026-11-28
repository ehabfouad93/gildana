-- The app also creates these on first use (src/lib/events/clickhouse.ts); kept here for reference and fresh installs.
CREATE TABLE IF NOT EXISTS insights.track_pageviews (
  site_id String, session_id String, pv_key String, path String, title String, ts DateTime64(3, 'UTC'),
  viewport_w UInt16, viewport_h UInt16, doc_h UInt32, device LowCardinality(String)
) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, path, ts) TTL toDateTime(ts) + INTERVAL 25 MONTH;
CREATE TABLE IF NOT EXISTS insights.track_pageview_stats (
  site_id String, session_id String, pv_key String, active_sec UInt32, scroll_pct UInt8, doc_h UInt32, ts DateTime64(3, 'UTC')
) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, session_id, pv_key) TTL toDateTime(ts) + INTERVAL 25 MONTH;
CREATE TABLE IF NOT EXISTS insights.track_events (
  site_id String, session_id String, path String, type LowCardinality(String), name String, value Nullable(Float64), ts DateTime64(3, 'UTC'),
  x_pct Nullable(Float32), y_px Nullable(Int32), doc_w Nullable(UInt32), doc_h Nullable(UInt32), selector String, text String,
  device LowCardinality(String), props String
) ENGINE = MergeTree PARTITION BY toYYYYMM(ts) ORDER BY (site_id, type, path, ts) TTL toDateTime(ts) + INTERVAL 25 MONTH;
