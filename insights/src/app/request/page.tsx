import type { Metadata } from "next";
import Link from "next/link";
import { JoinForm } from "@/components/join-form";
import { JoinPitch } from "@/components/landing";
import { externalReferrer, utmFrom } from "@/lib/landing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { absolute: "Request to join · Gildana Insights" },
  description: "Tell us about your business and we'll open your Gildana Insights workspace with you: every ad platform, your website and your customers in one dashboard. A reply the same working day.",
};

/**
 * The "Request to join" form on a page of its own: the link to put in ads,
 * bios, email signatures and WhatsApp messages. Same form and same inbox
 * (Admin → Join requests) as the landing page; UTM tags on the link are kept.
 */
export default async function RequestPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return (
    <main className="min-h-screen bg-side text-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
        <Link href="/" className="flex items-baseline gap-2">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">Gildana</span>
          <span className="text-lg font-semibold">Insights</span>
        </Link>
        <Link href="/login" className="text-sm text-side-ink hover:text-white">Sign in</Link>
      </header>
      <section className="mx-auto grid max-w-6xl items-start gap-10 px-4 pb-16 pt-6 sm:px-6 md:pt-12 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <JoinPitch heading="h1" />
          <p className="mt-6 text-sm text-side-ink">Want the full picture first? <Link href="/#features" className="text-accent hover:underline">See what&apos;s inside Insights</Link>.</p>
        </div>
        <JoinForm source="link" utm={utmFrom(q)} referrer={await externalReferrer()} sent={q.sent === "1"} />
      </section>
    </main>
  );
}
