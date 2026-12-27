"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * Instant feedback for every click that waits on the server: a thin progress
 * bar at the top for page changes and form submissions, and the pressed
 * submit button dimmed with a spinner (and not pressable twice) until the
 * page updates. Purely visual — it never blocks or changes what the click does.
 */
export function ClickFeedback() {
  const [busy, setBusy] = useState(false);
  const pathname = usePathname();
  const search = useSearchParams();
  const pressed = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAt = useRef(0);

  const done = () => {
    setBusy(false);
    pressed.current?.removeAttribute("data-pending");
    pressed.current = null;
    if (timer.current) clearTimeout(timer.current);
  };
  const start = (btn?: HTMLElement | null) => {
    startedAt.current = Date.now();
    setBusy(true);
    if (btn) { btn.setAttribute("data-pending", ""); pressed.current = btn; }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(done, 20_000); // never stuck
  };

  // A new URL means the navigation finished.
  useEffect(() => { done(); }, [pathname, search]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement).closest("a");
      if (!a || a.target || a.hasAttribute("download")) return;
      const href = a.getAttribute("href") ?? "";
      if (!href || href.startsWith("#") || href.startsWith("/api/") || /^(mailto|tel|javascript):/i.test(href)) return;
      try {
        const u = new URL(href, location.href);
        if (u.origin !== location.origin || (u.pathname === location.pathname && u.search === location.search)) return;
      } catch { return; }
      start();
    };
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (form.target === "_blank") return;
      const btn = (e.submitter as HTMLElement | null) ?? form.querySelector<HTMLElement>("button:not([type=button]), input[type=submit]");
      // Let React handle the submit first. Feedback when the browser submits (GET filters…) or a
      // server action takes over (React prevents the default; Next marks those forms with $ACTION fields).
      setTimeout(() => { if (!e.defaultPrevented || form.querySelector('input[name^="$ACTION"]') || form.action.startsWith("javascript:")) start(btn); }, 0);
    };
    // A server action is a fetch with a Next-Action header: it's finished when its answer has
    // arrived (and React has had a moment to apply it). A redirect it causes changes the URL instead.
    const realFetch = window.fetch;
    let inflight = 0;
    const isAction = (init?: RequestInit) => {
      const h = init?.headers;
      if (!h) return false;
      if (h instanceof Headers) return h.has("next-action");
      if (Array.isArray(h)) return h.some(([k]) => k.toLowerCase() === "next-action");
      return Object.keys(h).some((k) => k.toLowerCase() === "next-action");
    };
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!isAction(init)) return realFetch(input, init);
      inflight++;
      try { return await realFetch(input, init); }
      finally { inflight--; if (!inflight) setTimeout(() => { if (!inflight && pressed.current) done(); }, 150); }
    }) as typeof fetch;
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    return () => { window.fetch = realFetch; document.removeEventListener("click", onClick, true); document.removeEventListener("submit", onSubmit, true); };
  }, []);

  return (
    <div aria-hidden className={`no-print pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden transition-opacity ${busy ? "opacity-100" : "opacity-0"}`}>
      <div className={`h-full w-1/3 bg-accent ${busy ? "animate-[loadbar_1.1s_ease-in-out_infinite]" : ""}`} />
    </div>
  );
}
