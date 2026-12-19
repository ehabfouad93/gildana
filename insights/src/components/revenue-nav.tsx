import Link from "next/link";

const TABS = [{ href: "/revenue", label: "Results" }, { href: "/revenue/models", label: "Prediction models" }, { href: "/revenue/experiments", label: "Experiments" }];

/** Tabs across the Revenue section. */
export function RevenueNav({ active, right }: { active: string; right?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-2 border-b border-line">
      <nav className="flex flex-wrap gap-1 text-sm" aria-label="Revenue">
        {TABS.map((t) => (
          <Link key={t.href} href={t.href} aria-current={active === t.href ? "page" : undefined}
            className={`-mb-px border-b-2 px-3 py-2 text-[14px] ${active === t.href ? "border-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>{t.label}</Link>
        ))}
      </nav>
      {right && <div className="pb-1.5">{right}</div>}
    </div>
  );
}
