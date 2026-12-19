import Link from "next/link";
import { db } from "@/lib/db";

/** Tabs across the Gildana admin pages, with what is waiting. */
export async function AdminNav({ active, admin }: { active: string; admin: boolean }) {
  const [joins, claims] = admin ? await Promise.all([
    db.joinRequest.count({ where: { status: "new" } }),
    db.accountClaim.count({ where: { status: "pending" } }),
  ]) : [0, 0];
  const tabs: [string, string, number][] = [
    ["/admin/clients", "Clients", 0],
    ...(admin ? ([["/admin/requests", "Join requests", joins], ["/admin/access", "Access requests", claims], ["/admin/health", "Sync health", 0], ["/admin/platforms", "Platforms", 0], ["/admin/team", "Gildana team", 0]] as [string, string, number][]) : []),
  ];
  return (
    <nav className="mb-4 flex flex-wrap gap-1 border-b border-line text-sm" aria-label="Admin">
      {tabs.map(([href, label, n]) => (
        <Link key={href} href={href} aria-current={active === href ? "page" : undefined}
          className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[14px] ${active === href ? "border-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>
          {label}{n > 0 && <span className="rounded-full bg-[#FDF2DC] px-1.5 text-[11px] font-bold text-[#9A6A0C]">{n}</span>}
        </Link>
      ))}
    </nav>
  );
}

export const AdminBadge = () => <span className="pill bg-[#C6F36B] text-[11px] font-bold uppercase tracking-wide text-forest">Gildana admin</span>;
