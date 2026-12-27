/** Small pieces shared by the report pages, as drawn in the concepts. */

const TONE = {
  good: "bg-[#E3F7EC] text-[#0E8A50]", bad: "bg-[#FDECE8] text-[#B4432F]", warn: "bg-[#FDF2DC] text-[#9A6A0C]",
  info: "bg-[#E4F1FC] text-[#1F6FB0]", flat: "bg-[#EEF1EE] text-[#55625B]",
} as const;
export type Tone = keyof typeof TONE;

export function Pill({ tone = "flat", children, className = "" }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${TONE[tone]} ${className}`}>{children}</span>;
}

/** A soft line + area for a card. */
export function Spark({ values, color = "#12B76A", height = 34 }: { values: (number | null)[]; color?: string; height?: number }) {
  const ok = values.filter((x): x is number => x != null && Number.isFinite(x));
  if (ok.length < 2) return <div style={{ height }} />;
  const min = Math.min(...ok), max = Math.max(...ok), span = max - min || 1, W = 120, H = height;
  const pts = values.map((x, i) => [(i / (values.length - 1)) * W, x == null ? null : H - 3 - ((x - min) / span) * (H - 8)] as const).filter((p): p is readonly [number, number] => p[1] != null);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height }} aria-hidden="true">
      <path d={`${line} L${pts[pts.length - 1][0].toFixed(1)} ${H} L${pts[0][0].toFixed(1)} ${H} Z`} fill={color} opacity=".12" />
      <path d={line} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A number card: label, a pill on the right, the value with a small unit, a sparkline. */
export function StatCard({ label, value, unit, pill, tone = "flat", spark, color, sub }: {
  label: string; value: React.ReactNode; unit?: string; pill?: React.ReactNode; tone?: Tone; spark?: (number | null)[]; color?: string; sub?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-[14px] border border-line bg-panel px-3.5 pb-2 pt-3">
      <div className="flex items-center justify-between gap-2 text-xs text-muted">
        <span className="truncate">{label}</span>
        {pill != null && <span className={`shrink-0 rounded-full px-[7px] py-[2px] text-[11px] font-bold tabular-nums ${TONE[tone]}`}>{pill}</span>}
      </div>
      <div className="mb-1 mt-1.5 text-[22px] font-semibold leading-tight tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]">
        {value}{unit && <small className="ms-1 text-[11px] font-medium tracking-normal text-muted">{unit}</small>}
      </div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
      {spark && <Spark values={spark} color={color} />}
    </div>
  );
}

/** Rows of label · bar · value, like "Spend · by company". */
export function BarList({ items, format = (n) => String(n) }: { items: { label: React.ReactNode; value: number; color?: string; sub?: string }[]; format?: (n: number) => string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="grid gap-2">
      {items.map((i, k) => (
        <div key={k} className="grid grid-cols-[minmax(90px,150px)_1fr_auto] items-center gap-3 text-[13px]">
          <span className="truncate">{i.label}</span>
          <span className="block h-2 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${Math.max(1.5, (i.value / max) * 100)}%`, background: i.color ?? "#12B76A" }} /></span>
          <b className="text-end tabular-nums">{format(i.value)}</b>
        </div>
      ))}
    </div>
  );
}

/** A thin share bar with the % next to it. */
export function ShareBar({ share, color = "#12B76A" }: { share: number; color?: string }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <span className="block h-1.5 w-24 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${Math.max(1.5, Math.min(100, share * 100))}%`, background: color }} /></span>
      <small className="w-9 text-xs tabular-nums text-muted">{Math.round(share * 100)}%</small>
    </span>
  );
}

/** A card with a 15px title and an optional note on the right. */
export function Panel({ title, right, children, className = "" }: { title: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`card !px-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h3 className="text-[15px] font-semibold">{title}</h3>{right && <div className="text-[13px] text-muted">{right}</div>}</div>
      {children}
    </div>
  );
}

export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-05-01" → "1 May". */
export const dayLabel = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
/** "1 May → 30 May 2026". */
export const rangeLabel = (r: { from: string; to: string }) => `${dayLabel(r.from)} → ${dayLabel(r.to)} ${r.to.slice(0, 4)}`;
/** 2410000 → "2.41M". */
export const short = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: Math.abs(n) >= 1e6 ? 2 : 1 }).format(n);
