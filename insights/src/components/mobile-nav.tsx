"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Brand } from "./brand";

/**
 * Phones and small tablets: a top bar with a menu button that opens the same
 * navigation as the desktop sidebar in a drawer. Closes after navigating.
 */
export function MobileNav({ children }: { children: React.ReactNode }) {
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
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-white/90 px-4 py-2.5 backdrop-blur">
        <Link href="/" aria-label="Signalytics by Gildana"><Brand size={28} /></Link>
        <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}
          className="rounded-xl border border-line px-3 py-2 text-sm font-medium text-forest hover:bg-mint">☰ Menu</button>
      </header>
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
