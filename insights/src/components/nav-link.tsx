"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";

/** Small spinner while the clicked page loads. */
function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="ms-1 inline-block h-3 w-3 animate-spin rounded-full border-2 border-brand/30 border-t-brand align-middle" aria-hidden /> : null;
}

function useActive(href: string) {
  const path = usePathname();
  return path === href || (href !== "/" && path.startsWith(href + "/"));
}

/** A sidebar row: icon, label and, on the right, a count or a signal. The open page gets a soft green fill and a dot. */
export function NavLink({ href, icon, right, children }: { href: string; icon?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode }) {
  const active = useActive(href);
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-2.5 rounded-xl px-2 py-[5px] text-[13.5px] transition ${active ? "bg-mint font-semibold text-forest shadow-[inset_0_0_0_1px_#D3ECDD]" : "text-side-ink hover:bg-bg"}`}
    >
      {icon && <span className={active ? "text-accent" : "text-[#7D8A83]"}>{icon}</span>}
      <span className="min-w-0 truncate">{children}</span>
      <Pending />
      {right && <span className="ms-auto">{right}</span>}
      {active && !right && <span className="ms-auto h-[7px] w-[7px] rounded-full bg-brand shadow-[0_0_0_3px_rgba(18,183,106,.18)]" />}
    </Link>
  );
}

/** A channel chip (Google, Programmatic, Websites). */
export function ChipLink({ href, dot, children }: { href: string; dot: string; children: React.ReactNode }) {
  const active = useActive(href);
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={`flex items-center gap-1.5 rounded-full border px-2 py-[3px] text-[12px] transition ${active ? "border-forest bg-forest text-white" : "border-line text-side-ink hover:bg-bg"}`}>
      <i className="h-2 w-2 rounded-[3px]" style={{ background: dot }} />
      {children}
    </Link>
  );
}

/** A square icon button in the setup row (Ad accounts, Companies, Team, Settings). */
export function IconLink({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  const active = useActive(href);
  return (
    <Link href={href} title={label} aria-label={label} aria-current={active ? "page" : undefined}
      className={`grid h-[34px] w-9 place-items-center rounded-[10px] border transition ${active ? "border-forest bg-forest text-lime" : "border-line text-muted hover:bg-bg hover:text-forest"}`}>
      {children}
    </Link>
  );
}
