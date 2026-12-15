/**
 * Keyword opportunities from Google Search Console rows. Pure functions.
 * CTR numbers are percentages (0–100), as gscRows returns them.
 */

export type KwRow = { query: string; page: string; clicks: number; impressions: number; ctr: number; position: number };

/** Typical organic CTR by position (rounded industry averages, desktop+mobile). */
const CURVE = [0, 28, 15.5, 10.5, 7.5, 5.5, 4.2, 3.3, 2.7, 2.2, 1.9];
export function expectedCtr(position: number): number {
  const p = Math.max(1, position);
  if (p >= 20) return 0.5;
  if (p > 10) return 1.9 - ((p - 10) / 10) * 1.4;
  const lo = Math.floor(p), hi = Math.min(10, lo + 1);
  return CURVE[lo] + (CURVE[hi] - CURVE[lo]) * (p - lo);
}

/**
 * Keywords on positions 4–20 with real demand: moving them into the top 3
 * is usually a content/internal-link job, not a new page. `gain` = extra
 * monthly-ish clicks at position 3 for the same impressions.
 */
export function strikingDistance(rows: KwRow[], minImpressions = 50) {
  return rows
    .filter((r) => r.position >= 4 && r.position <= 20 && r.impressions >= minImpressions)
    .map((r) => ({ ...r, gain: Math.max(0, Math.round((r.impressions * (expectedCtr(3) - r.ctr)) / 100)) }))
    .filter((r) => r.gain > 0)
    .sort((a, b) => b.gain - a.gain);
}

/** Ranking well but clicked far less than usual for the position: the title/description doesn't sell. */
export function lowCtr(rows: KwRow[], minImpressions = 100) {
  return rows
    .filter((r) => r.position <= 10 && r.impressions >= minImpressions)
    .map((r) => ({ ...r, expected: Math.round(expectedCtr(r.position) * 10) / 10, gain: Math.round((r.impressions * (expectedCtr(r.position) - r.ctr)) / 100) }))
    .filter((r) => r.ctr < r.expected * 0.5 && r.gain > 0)
    .sort((a, b) => b.gain - a.gain);
}

/** Queries where 2+ of the site's pages each get a real share of impressions — they compete with each other. */
export function cannibalization(rows: KwRow[], minImpressions = 30, minShare = 0.1) {
  const by = new Map<string, KwRow[]>();
  for (const r of rows) by.set(r.query, [...(by.get(r.query) ?? []), r]);
  const out: { query: string; impressions: number; clicks: number; pages: { page: string; impressions: number; clicks: number; position: number }[] }[] = [];
  for (const [query, list] of by) {
    const total = list.reduce((a, r) => a + r.impressions, 0);
    if (total < minImpressions) continue;
    const pages = list.filter((r) => r.impressions / total >= minShare).sort((a, b) => b.impressions - a.impressions);
    if (pages.length >= 2) out.push({ query, impressions: total, clicks: list.reduce((a, r) => a + r.clicks, 0), pages: pages.map((r) => ({ page: r.page, impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10 })) });
  }
  return out.sort((a, b) => b.impressions - a.impressions);
}

/** Pages that lost 30%+ of their clicks versus the previous period of the same length. */
export function decaying(cur: { key: string; clicks: number }[], prev: { key: string; clicks: number }[], minClicks = 10, drop = 0.3) {
  const now = new Map(cur.map((r) => [r.key, r.clicks]));
  return prev
    .filter((p) => p.clicks >= minClicks)
    .map((p) => ({ page: p.key, before: p.clicks, after: now.get(p.key) ?? 0 }))
    .filter((r) => r.after <= r.before * (1 - drop))
    .map((r) => ({ ...r, lost: r.before - r.after, change: Math.round(((r.after - r.before) / r.before) * 100) }))
    .sort((a, b) => b.lost - a.lost);
}

const QUESTION = /^(what|how|why|when|where|who|which|can|does|do|is|are|should|best|top|ما|ماذا|كيف|لماذا|متى|أين|هل|كم|افضل|أفضل)\b/i;
/** Searches phrased as questions or long enough to be what people would ask an assistant. */
export const questionQueries = (rows: { query: string; impressions: number }[]) =>
  rows.filter((r) => QUESTION.test(r.query.trim()) || r.query.trim().split(/\s+/).length >= 5).sort((a, b) => b.impressions - a.impressions);
