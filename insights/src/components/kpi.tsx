import { LOWER_IS_BETTER, delta, type Derived } from "@/lib/metrics";
import { compact, money, num, pct, ratio } from "@/lib/format";
import type { Dict } from "@/lib/i18n";

export type MetricKey = "spend" | "impressions" | "reach" | "clicks" | "ctr" | "cpc" | "cpm" | "conversions" | "leads" | "cpl" | "cpa" | "roas" | "value" | "frequency" | "convRate" | "videoViews";

export function fmtMetric(k: MetricKey, v: number | null, currency: string): string {
  switch (k) {
    case "spend": case "value": return money(v, currency, 0);
    case "cpc": case "cpm": case "cpl": case "cpa": return money(v, currency, 2);
    case "ctr": case "convRate": return pct(v);
    case "roas": return ratio(v);
    case "frequency": return num(v, 2);
    case "impressions": case "reach": case "videoViews": return compact(v);
    default: return num(v, 0);
  }
}

export const METRIC_LABEL = (t: Dict): Record<MetricKey, string> => ({
  spend: t.spendLabel, impressions: t.impressions, reach: t.reach, clicks: t.clicks, ctr: t.ctr, cpc: t.cpc, cpm: t.cpm,
  conversions: t.conversions, leads: t.leads, cpl: t.cpl, cpa: t.cpa, roas: t.roas, value: t.value, frequency: t.frequency,
  convRate: "Conv. rate", videoViews: "Video views",
});

/** Each card's line colour, as in the design. */
const SPARK: Partial<Record<MetricKey, string>> = {
  spend: "#12B76A", impressions: "#0E9384", clicks: "#2ED3B7", ctr: "#3B9EEB", cpc: "#0E9384", cpm: "#F3B547",
  conversions: "#12B76A", leads: "#12B76A", cpl: "#0E9384", cpa: "#2ED3B7", roas: "#12B76A", reach: "#F0705A",
  value: "#12B76A", frequency: "#F3B547", convRate: "#3B9EEB", videoViews: "#2ED3B7",
};
const MONEY = new Set<MetricKey>(["spend", "value", "cpc", "cpm", "cpl", "cpa"]);

/** The number on a card: money as a short number with the currency after it, small (2.41M EGP). */
function kpiValue(k: MetricKey, v: number | null, currency: string): { n: string; unit: string } {
  if (!MONEY.has(k)) return { n: k === "clicks" || k === "conversions" || k === "leads" ? (v != null && v >= 100_000 ? compact(v) : num(v, 0)) : fmtMetric(k, v, currency), unit: "" };
  if (v == null || !Number.isFinite(v)) return { n: "—", unit: "" };
  const n = Math.abs(v) >= 10_000 ? new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v) : v.toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) < 100 ? 2 : Math.abs(v) < 1000 ? 1 : 0 });
  return { n, unit: currency };
}

/** A small line + soft area of one metric over the days of the range. */
function Spark({ values, color }: { values: (number | null)[]; color: string }) {
  const raw = values.map((x) => (x == null || !Number.isFinite(x) ? null : x));
  // Averaged into about ten steps, so the card shows the direction rather than daily noise.
  const step = Math.max(1, Math.ceil(raw.length / 10));
  const pts: (number | null)[] = [];
  for (let i = 0; i < raw.length; i += step) {
    const g = raw.slice(i, i + step).filter((x): x is number => x != null);
    pts.push(g.length ? g.reduce((a, b) => a + b, 0) / g.length : null);
  }
  const ok = pts.filter((x): x is number => x != null);
  if (ok.length < 2) return <div className="h-[34px]" />;
  const min = Math.min(...ok), max = Math.max(...ok), span = max - min || 1;
  const W = 120, H = 34;
  const xy = pts.map((x, i) => [(i / (pts.length - 1)) * W, x == null ? null : H - 3 - ((x - min) / span) * (H - 8)] as const)
    .filter((p): p is readonly [number, number] => p[1] != null);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[34px] w-full" aria-hidden="true">
      <path d={`${line} L${xy[xy.length - 1][0].toFixed(1)} ${H} L${xy[0][0].toFixed(1)} ${H} Z`} fill={color} opacity=".12" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const fmtDelta = (d: number) => `${d > 0 ? "+" : "−"}${Math.abs(d) < 10 ? Math.abs(d).toFixed(1) : Math.round(Math.abs(d))}%`;

export function KpiGrid({ cur, prev, keys, currency, t, series }: {
  cur: Derived; prev?: Derived; keys: MetricKey[]; currency: string; t: Dict;
  /** Daily values for the sparklines (the `daily()` rows). */
  series?: Partial<Record<MetricKey, number | null>>[];
}) {
  const labels = METRIC_LABEL(t);
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
      {keys.map((k) => {
        const d = prev ? delta(cur[k] as number | null, prev[k] as number | null) : null;
        // Spend going up is neither good nor bad: it shows grey.
        const tone = d == null ? "" : k === "spend" || Math.abs(d) < 0.05 ? "bg-[#EEF1EE] text-[#55625B]" : (LOWER_IS_BETTER.has(k) ? d < 0 : d > 0) ? "bg-[#E3F7EC] text-good" : "bg-[#FDECE8] text-[#B4432F]";
        const v = kpiValue(k, cur[k] as number | null, currency);
        return (
          <div key={k} className="min-w-0 rounded-[14px] border border-line bg-panel px-3.5 pb-2 pt-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted">
              <span className="truncate">{labels[k]}</span>
              {d != null && <span className={`shrink-0 rounded-full px-[7px] py-[2px] text-[11px] font-bold tabular-nums ${tone}`} title={t.vsPrev}>{fmtDelta(d)}</span>}
            </div>
            <div className="mb-1 mt-1.5 text-[22px] font-semibold leading-tight tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]">
              {v.n}{v.unit && <small className="ms-1 text-[11px] font-medium tracking-normal text-muted">{v.unit}</small>}
            </div>
            {series && <Spark values={series.map((r) => (r[k] as number | null | undefined) ?? null)} color={SPARK[k] ?? "#12B76A"} />}
          </div>
        );
      })}
    </div>
  );
}
