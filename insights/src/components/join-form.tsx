"use client";

import { useActionState } from "react";
import { requestJoinAction } from "@/app/actions/join";
import { AD_SPEND } from "@/lib/join-request";

const PLATFORM_CHOICES = [
  { value: "META", label: "Meta" },
  { value: "GOOGLE", label: "Google Ads" },
  { value: "TIKTOK", label: "TikTok" },
  { value: "SNAPCHAT", label: "Snapchat" },
  { value: "LINKEDIN", label: "LinkedIn" },
  { value: "DV360", label: "DV360" },
];

/**
 * "Request to join": the same form on the landing page (source "landing") and
 * on /request (source "link"). UTM tags and the referring site are carried in
 * hidden fields so each request records where it came from.
 */
export function JoinForm({ source, utm, referrer, sent = false }: { source: "landing" | "link"; utm: Record<string, string>; referrer: string; sent?: boolean }) {
  const [state, action, pending] = useActionState(requestJoinAction, sent ? { sent: true, error: null } : null);

  if (state?.sent) {
    return (
      <div className="rounded-2xl bg-white p-6 text-ink shadow-xl sm:p-8" role="status">
        <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-green-100 text-xl text-good">✓</div>
        <h3 className="text-xl font-semibold">Thank you, that&apos;s with us</h3>
        <p className="mt-2 text-sm text-muted">
          We&apos;ll reply by email today or the next working day to book a short call, see your accounts and open your workspace.
        </p>
      </div>
    );
  }

  return (
    <form action={action} className="space-y-3 rounded-2xl bg-white p-6 text-ink shadow-xl sm:p-8">
      <input type="hidden" name="source" value={source} />
      {Object.entries(utm).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {referrer && <input type="hidden" name="ref" value={referrer} />}

      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className="label" htmlFor="j-name">Your name *</label><input className="input" id="j-name" name="name" required maxLength={120} autoComplete="name" /></div>
        <div><label className="label" htmlFor="j-job">Job title</label><input className="input" id="j-job" name="jobTitle" maxLength={120} autoComplete="organization-title" placeholder="Marketing Manager, Owner…" /></div>
        <div><label className="label" htmlFor="j-email">Work email *</label><input className="input" id="j-email" name="email" type="email" required maxLength={190} autoComplete="email" /></div>
        <div><label className="label" htmlFor="j-phone">WhatsApp number</label><input className="input" id="j-phone" name="phone" type="tel" maxLength={32} autoComplete="tel" placeholder="+20 …" /></div>
        <div><label className="label" htmlFor="j-company">Business or agency name</label><input className="input" id="j-company" name="company" maxLength={150} autoComplete="organization" /></div>
        <div><label className="label" htmlFor="j-site">Website</label><input className="input" id="j-site" name="site" maxLength={200} autoComplete="url" placeholder="example.com" /></div>
      </div>

      <fieldset>
        <legend className="label">You are</legend>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 has-[:checked]:border-accent has-[:checked]:bg-amber-50">
            <input type="radio" name="kind" value="brand" defaultChecked /> One business
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 has-[:checked]:border-accent has-[:checked]:bg-amber-50">
            <input type="radio" name="kind" value="agency" /> An agency (several brands)
          </label>
        </div>
      </fieldset>

      <div>
        <label className="label" htmlFor="j-spend">Monthly ad spend</label>
        <select className="input" id="j-spend" name="adSpend" defaultValue="">
          <option value="">Choose…</option>
          {AD_SPEND.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </select>
      </div>

      <fieldset>
        <legend className="label">Where you advertise</legend>
        <div className="flex flex-wrap gap-2 text-sm">
          {PLATFORM_CHOICES.map((p) => (
            <label key={p.value} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-line px-3 py-1 has-[:checked]:border-accent has-[:checked]:bg-amber-50">
              <input type="checkbox" name="platforms" value={p.value} className="accent-[var(--accent)]" /> {p.label}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label className="label" htmlFor="j-about">What do you want to see in one place?</label>
        <textarea className="input min-h-24" id="j-about" name="about" maxLength={2000} placeholder="e.g. we run Meta and Google for 3 brands and want one report, plus which ads bring real buyers" />
      </div>

      {/* Hidden from people, irresistible to bots. */}
      <div className="absolute -left-[9999px]" aria-hidden="true">
        <label htmlFor="j-hp">Leave this empty</label>
        <input id="j-hp" name="hp_website" tabIndex={-1} autoComplete="off" />
      </div>

      {state?.error && <p className="rounded-lg bg-red-50 p-3 text-sm text-bad" role="alert">{state.error}</p>}
      <button className="btn w-full justify-center !py-3 !text-base" disabled={pending}>{pending ? "Sending…" : "Request to join"}</button>
      <p className="text-center text-xs text-muted">A reply the same working day. Already a client? <a href="/login" className="text-accent hover:underline">Sign in</a></p>
    </form>
  );
}
