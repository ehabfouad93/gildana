import Link from "next/link";
import { db } from "@/lib/db";

const TABS = [["", "Setup"], ["/analytics", "Analytics"], ["/heatmaps", "Heatmaps"], ["/recordings", "Sessions"], ["/seo", "SEO"], ["/geo", "GEO · AI search"]] as const;

/** The header every website page shares: crumbs, the site's tile, name and address, whether tracking is live, and the tabs. */
export async function SiteNav({ id, active, name, domain, right }: { id: string; active: string; name: string; domain: string; right?: React.ReactNode }) {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [last, recordings] = await Promise.all([
    db.trackSession.findFirst({ where: { siteId: id }, orderBy: { lastSeenAt: "desc" }, select: { lastSeenAt: true } }),
    db.trackSession.count({ where: { siteId: id, hasReplay: true, startedAt: { gte: since } } }),
  ]);
  const live = last && Date.now() - last.lastSeenAt.getTime() < 2 * 86_400_000;
  return (
    <div className="mb-5">
      <div className="mb-1 flex items-center gap-1 text-[13px] text-muted">
        <Link href="/sites" className="hover:text-ink">Websites</Link><span>/</span><span className="text-ink">{name}</span>
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="serif grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[10px] bg-forest text-[20px] text-lime">{name.slice(0, 1).toUpperCase()}</span>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{name}</h1>
          <span className="text-[15px] text-muted">{domain}</span>
          {live
            ? <span className="pill bg-[#E3F7EC] text-good">● Tracking live</span>
            : <Link href={`/sites/${id}`} className="pill bg-[#EEF1EE] text-[#55625B]">○ {last ? "No visits in 2 days" : "Not receiving yet"}</Link>}
        </div>
        {right && <div className="no-print flex flex-wrap items-center gap-2">{right}</div>}
      </div>
      <nav className="no-print flex flex-wrap gap-1 border-b border-line">
        {TABS.map(([p, label]) => (
          <Link key={p} href={`/sites/${id}${p}`} className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[14px] ${active === p ? "border-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>
            {label}
            {p === "/recordings" && recordings > 0 && <small className="text-[11px] text-muted">{recordings.toLocaleString("en-US")}</small>}
          </Link>
        ))}
      </nav>
    </div>
  );
}
