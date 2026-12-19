import Link from "next/link";

const TABS = [
  { href: "/customers", label: "People" }, { href: "/customers/next-actions", label: "Next actions" }, { href: "/customers/audiences", label: "Audiences" }, { href: "/customers/journeys", label: "Journeys" }, { href: "/customers/whatsapp", label: "WhatsApp" },
  { href: "/customers/crm", label: "CRM & conversions" }, { href: "/customers/import", label: "Import" }, { href: "/customers/review", label: "Identity review" }, { href: "/customers/projects", label: "Projects" },
];

/** Tabs across the Customers section. */
export function CustomersNav({ active }: { active: string }) {
  return (
    <nav className="mb-4 flex flex-wrap gap-1 border-b border-line text-sm" aria-label="Customers">
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} aria-current={active === t.href ? "page" : undefined}
          className={`-mb-px border-b-2 px-3 py-2 text-[14px] ${active === t.href ? "border-accent font-semibold text-ink" : "border-transparent text-muted hover:text-ink"}`}>{t.label}</Link>
      ))}
    </nav>
  );
}
