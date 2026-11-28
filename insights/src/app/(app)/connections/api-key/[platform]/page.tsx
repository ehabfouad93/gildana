import Link from "next/link";
import { notFound } from "next/navigation";
import { ApiKeyConnect } from "@/components/api-key-connect";
import { PageHeader } from "@/components/shell";
import { PLATFORM_META, platformFromSlug } from "@/lib/platforms";
import { requireViewer } from "@/lib/tenancy";

export const metadata = { title: "Connect with an API token" };

export default async function ApiKeyPage({ params, searchParams }: { params: Promise<{ platform: string }>; searchParams: Promise<{ state?: string }> }) {
  await requireViewer();
  const platform = platformFromSlug((await params).platform);
  const { state } = await searchParams;
  if (!platform || !state) notFound();
  const label = PLATFORM_META[platform].label;
  return (
    <>
      <PageHeader title={`Connect ${label}`} sub="With an API token from your account">
        <Link className="btn-ghost" href="/connections">← Ad accounts</Link>
      </PageHeader>
      <ApiKeyConnect state={state} platform={PLATFORM_META[platform].slug} label={label} />
    </>
  );
}
