/**
 * The Campaigns page's plain-words verdict for each campaign — Scale, Keep,
 * Watch, Fix or Learning — from its cost per result against the average of
 * the campaigns shown, its share of the spend and its last weeks.
 */
export type Verdict = "scale" | "keep" | "watch" | "fix" | "learning";

export type VerdictInput = {
  spend: number;
  results: number;
  /** Results per week, oldest first (the sparkline). */
  weeks: number[];
  active: boolean;
};

/** The average cost per result of the given rows (total spend / total results), or null. */
export function averageCost(rows: { spend: number; results: number }[]): number | null {
  const s = rows.reduce((a, r) => a + r.spend, 0), n = rows.reduce((a, r) => a + r.results, 0);
  return n > 0 ? s / n : null;
}

/** Change of the last 4 weeks against the 4 before, in %, or null without enough data. */
export function trend(weeks: number[]): number | null {
  if (weeks.length < 8) return null;
  const a = weeks.slice(-8, -4).reduce((x, y) => x + y, 0), b = weeks.slice(-4).reduce((x, y) => x + y, 0);
  return a > 0 ? ((b - a) / a) * 100 : null;
}

/** `bigSpend`: what counts as a big budget here (e.g. the average spend per campaign). */
export function verdict(r: VerdictInput, avg: number | null, bigSpend: number): Verdict {
  if (r.spend <= 0) return r.active ? "learning" : "keep";
  const big = r.spend >= bigSpend;
  if (r.results < 5 || avg == null) {
    // Real money spent with nothing to show for it.
    if (r.results === 0 && avg != null && r.spend > avg * 3 && big) return "fix";
    return r.active ? "learning" : "keep";
  }
  const cost = r.spend / r.results;
  const t = trend(r.weeks);
  if (cost >= avg * 1.6 && big) return "fix";
  if (cost >= avg * 1.2 || (t != null && t <= -25)) return "watch";
  if (cost <= avg * 0.85 && r.active && (t == null || t > -10)) return "scale";
  return "keep";
}
