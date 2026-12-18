"use client";

import Link from "next/link";
import { startTransition, useActionState } from "react";
import { decideAction } from "@/app/actions/todo";

/** The two buttons on a morning-brief card: open the change in the to-do list, or put it away for now. */
export function BriefButtons({ id, cta, canDismiss }: { id: string; cta: string; canDismiss: boolean }) {
  const [res, action, pending] = useActionState(decideAction, null);
  if (res?.ok) return <span className="text-xs text-good">✓ Put away for a week</span>;
  return (
    <div className="flex items-center gap-2.5">
      <Link href={`/actions#a-${id}`} className="rounded-lg bg-brand px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90">{cta}</Link>
      {canDismiss && (
        <button type="button" disabled={pending} className="text-xs text-muted hover:text-ink" onClick={() => {
          const fd = new FormData(); fd.set("id", id); fd.set("op", "dismiss");
          startTransition(() => action(fd));
        }}>{pending ? "…" : "Not now"}</button>
      )}
      {res && !res.ok && <span className="text-[11px] text-bad">{res.message}</span>}
    </div>
  );
}
