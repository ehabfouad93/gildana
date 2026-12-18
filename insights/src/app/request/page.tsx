import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { JoinForm } from "@/components/join-form";
import { JoinPitch } from "@/components/landing";
import { externalReferrer, utmFrom } from "@/lib/landing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { absolute: "Request to join · Signalytics" },
  description: "Tell us about your business and we'll open your Signalytics workspace with you: every ad platform, your website and your customers in one dashboard. A reply the same working day.",
};

/**
 * The "Request to join" form on a page of its own: the link to put in ads,
 * bios, email signatures and WhatsApp messages. Same form and same inbox
 * (Admin → Join requests) as the landing page; UTM tags on the link are kept.
 */
export default async function RequestPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return (
    <main className="min-h-screen bg-forest text-white">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6">
        <Link href="/" aria-label="Signalytics by Gildana"><Brand dark /></Link>
        <Link href="/login" className="text-sm text-forest-ink hover:text-white">Sign in</Link>
      </header>
      <section className="mx-auto grid max-w-6xl items-start gap-10 px-4 pb-16 pt-6 sm:px-6 md:pt-12 lg:grid-cols-[0.9fr_1.1fr]">
        <div>
          <JoinPitch heading="h1" />
          <p className="mt-6 text-sm text-forest-ink">Want the full picture first? <Link href="/#features" className="text-lime hover:underline">See what&apos;s inside Signalytics</Link>.</p>
        </div>
        <JoinForm source="link" utm={utmFrom(q)} referrer={await externalReferrer()} sent={q.sent === "1"} />
      </section>
    </main>
  );
}
