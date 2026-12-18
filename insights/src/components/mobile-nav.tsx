"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Brand, Mark } from "./brand";
import { Icon } from "./icons";

/**
 * Phones and small tablets: a top bar with a menu button that opens the same
 * navigation as the desktop sidebar in a drawer. Closes after navigating.
 */
type Tab = { href: string; label: string; icon: "overview" | "campaigns" | "todo" | "ask"; badge?: number };

export function MobileNav({ children, client, who, tabs = [], ar = false }: {
  children: React.ReactNode;
  /** The workspace the person is looking at, shown in place of the wordmark. */
  client?: string | null;
  /** First letter goes in the avatar. */
  who?: string;
  /** Bottom tab bar; "More" always opens the full menu. */
  tabs?: Tab[];
  ar?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", esc);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", esc); document.body.style.overflow = ""; };
  }, [open]);

  return (
    <div className="no-print md:hidden">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-line bg-white/90 px-4 py-2.5 backdrop-blur">
        {client ? (
          <Link href="/overview" className="flex min-w-0 items-center gap-2.5">
            <Mark size={34} />
            <span className="min-w-0 leading-tight">
              <small className="block truncate text-[12px] text-muted">{client}</small>
              <b suppressHydrationWarning className="serif block truncate text-[21px] font-normal">{greeting(ar)}</b>
            </span>
          </Link>
        ) : <Link href="/" aria-label="Signalytics by Gildana"><Brand size={28} /></Link>}
        {who
          ? <Link href="/account" aria-label="My account" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand text-sm font-bold text-forest">{who.slice(0, 1).toUpperCase()}</Link>
          : <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}
              className="rounded-xl border border-line px-3 py-2 text-sm font-medium text-forest hover:bg-mint">☰ Menu</button>}
      </header>
      {tabs.length > 0 && (
        <nav className="fixed inset-x-0 bottom-0 z-30 grid border-t border-line bg-white/95 pb-[max(6px,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur" style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}>
          {tabs.map((x) => {
            const on = path === x.href || path.startsWith(x.href + "/");
            return (
              <Link key={x.href} href={x.href} className={`relative flex flex-col items-center gap-0.5 py-1 text-[11px] ${on ? "font-semibold text-accent" : "text-muted"}`}>
                <span className="relative">
                  <Icon name={x.icon} size={21} />
                  {!!x.badge && <b className="absolute -end-2 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#F0705A] px-1 text-[10px] font-bold text-white">{x.badge}</b>}
                </span>
                {x.label}
              </Link>
            );
          })}
          <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open} className="flex flex-col items-center gap-0.5 py-1 text-[11px] text-muted">
            <Icon name="more" size={21} />{ar ? "المزيد" : "More"}
          </button>
        </nav>
      )}
      {open && (
        <div className="fixed inset-0 z-40 flex" role="dialog" aria-modal="true">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-forest/40" onClick={() => setOpen(false)} />
          <div className="relative flex h-full w-72 max-w-[85vw] flex-col gap-2.5 overflow-y-auto bg-white p-4 shadow-2xl">
            <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
              className="absolute end-3 top-3 z-10 rounded-lg px-2 py-1 text-lg text-muted hover:bg-bg hover:text-forest">✕</button>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

function greeting(ar: boolean) {
  const h = new Date().getHours();
  if (ar) return h < 12 ? "صباح الخير" : "مساء الخير";
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
