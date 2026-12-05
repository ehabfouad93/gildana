"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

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
      <header className="sticky top-0 z-30 flex items-center justify-between bg-side px-4 py-3">
        <Link href="/" className="leading-tight">
          <span className="block text-[9px] font-semibold uppercase tracking-[0.25em] text-accent">Gildana</span>
          <span className="text-base font-semibold text-white">Insights</span>
        </Link>
        <button type="button" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}
          className="rounded-lg px-3 py-2 text-sm text-white hover:bg-white/10">☰ Menu</button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 flex" role="dialog" aria-modal="true">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
          <div className="relative flex h-full w-72 max-w-[85vw] flex-col overflow-y-auto bg-side p-4">
            <button type="button" onClick={() => setOpen(false)} aria-label="Close menu"
              className="absolute end-3 top-3 rounded-lg px-2 py-1 text-lg text-side-ink hover:bg-white/10 hover:text-white">✕</button>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
