import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Landing } from "@/components/landing";
import { db } from "@/lib/db";
import { externalReferrer, utmFrom } from "@/lib/landing";
import { homePath } from "@/lib/modules";
import { getViewer } from "@/lib/tenancy";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: { absolute: "Signalytics by Gildana — every ad platform, your website and your customers in one dashboard" },
  description: "Meta, Google, TikTok, Snapchat, LinkedIn and programmatic ads with website analytics, SEO, AI-search visibility and CRM revenue in one dashboard. Request to join.",
};

/** Signed-out visitors get the public one-page site; signed-in users go to their workspace. */
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const v = await getViewer();
  if (!v) return <Landing utm={utmFrom(await searchParams)} referrer={await externalReferrer()} />;
  if (v.isGildana && !v.clientId) redirect("/admin/clients");
  // A client's first visit goes to the setup wizard until they finish it.
  if (!v.isGildana && v.clientId && v.role !== "VIEWER" && !v.access && !v.modules.length) {
    const c = await db.client.findUnique({ where: { id: v.clientId }, select: { onboardedAt: true, _count: { select: { connections: true } } } });
    if (c && !c.onboardedAt && !c._count.connections) redirect("/welcome");
  }
  redirect(homePath(v.modules));
}
