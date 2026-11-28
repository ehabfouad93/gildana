import Link from "next/link";
import { redirect } from "next/navigation";
import { NewCampaignWizard } from "@/components/new-campaign-wizard";
import { PageHeader } from "@/components/shell";
import { claudeEnabled } from "@/lib/claude";
import { db } from "@/lib/db";
import { openaiEnabled } from "@/lib/openai";
import type { SP } from "@/lib/page";
import { accessWhere, canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { specFromExisting } from "@/platforms/meta/new-campaign";

export const metadata = { title: "New campaign" };

/** Create a Meta campaign from scratch, or start from an existing one (?from=<campaignId>). */
export default async function NewCampaign({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireModule("campaigns");
  if (!canFeature(v, "campaigns.create") || !canEdit(v)) redirect("/campaigns");
  const accounts = await db.adAccount.findMany({ where: { platform: "META", enabled: true, connection: { clientId: v.clientId }, ...accessWhere(v.access) }, orderBy: { name: "asc" }, select: { id: true, name: true, currency: true } });
  if (!accounts.length) return <><PageHeader title="New campaign" /><div className="card text-sm">Connect a Meta ad account first, on the <Link className="text-accent underline" href="/connections">Ad accounts</Link> page.</div></>;

  // Starting from an existing campaign: its biggest ad set's settings and its ads.
  let prefill = null, initial = accounts.find((a) => a.id === sp.account)?.id ?? accounts[0].id, fromName = "";
  if (typeof sp.from === "string") {
    const c = await db.campaign.findFirst({
      where: { id: sp.from, platform: "META", accountId: { in: accounts.map((a) => a.id) } },
      include: { adSets: { orderBy: { dailyBudget: "desc" }, take: 1 }, ads: { select: { name: true, creativeExternalId: true, headline: true }, take: 20 } },
    });
    if (c) {
      const s = c.adSets[0];
      prefill = specFromExisting({
        name: c.name, objective: c.objective, dailyBudget: c.dailyBudget != null ? Number(c.dailyBudget) : null, totalBudget: c.totalBudget != null ? Number(c.totalBudget) : null,
        adSet: s ? { optimizationGoal: s.optimizationGoal, dailyBudget: s.dailyBudget != null ? Number(s.dailyBudget) : null, targetingRaw: (s.targetingRaw ?? null) as Record<string, unknown> | null } : null,
        ads: c.ads,
      });
      initial = c.accountId; fromName = c.name;
    }
  }
  // From Customers → Audiences / Journeys: the synced custom audience as the targeting, the journey's exit list excluded.
  const destIds = (k: string) => (typeof sp[k] === "string" ? String(sp[k]).split(",").filter(Boolean).slice(0, 10) : []);
  if (destIds("include").length) {
    const ds = await db.audienceDestination.findMany({ where: { id: { in: [...destIds("include"), ...destIds("exclude")] }, platform: "META", externalId: { not: "" }, accountId: { in: accounts.map((a) => a.id) } }, include: { audience: { select: { name: true } } } });
    const item = (d: (typeof ds)[number]) => ({ type: "audience", value: d.name, externalId: d.externalId });
    const inc = ds.filter((d) => destIds("include").includes(d.id)), exc = ds.filter((d) => destIds("exclude").includes(d.id) && d.accountId === inc[0]?.accountId);
    if (inc.length) {
      initial = inc[0].accountId;
      prefill = { ...(prefill ?? {}), name: typeof sp.name === "string" ? sp.name.slice(0, 120) : `${inc[0].audience.name} — retargeting`, groups: [inc.map(item)], exclusions: exc.map(item), advantageAudience: false } as typeof prefill;
      fromName = inc[0].audience.name;
      // Approved creatives from the library (journey step), reused as they are.
      const assets = destIds("assets").length ? await db.contentAsset.findMany({ where: { id: { in: destIds("assets") }, clientId: v.clientId, status: "approved", accountId: inc[0].accountId, creativeExternalId: { not: "" } } }) : [];
      if (assets.length) prefill = { ...prefill, ads: assets.map((x, i) => ({ name: x.name || `Ad ${i + 1}`, source: "copy" as const, creativeId: x.creativeExternalId })) } as typeof prefill;
    }
  }
  const ads = await db.ad.findMany({
    where: { accountId: { in: accounts.map((a) => a.id) }, creativeExternalId: { not: "" } }, orderBy: { updatedAt: "desc" }, take: 400,
    select: { accountId: true, name: true, headline: true, creativeExternalId: true, campaign: { select: { name: true } } },
  });
  const existingAds: Record<string, { creativeId: string; name: string; headline: string; campaign: string }[]> = {};
  for (const a of ads) (existingAds[a.accountId] ??= []).push({ creativeId: a.creativeExternalId, name: a.name, headline: a.headline, campaign: a.campaign.name });
  const client = await db.client.findUniqueOrThrow({ where: { id: v.clientId }, select: { requireApproval: true } });

  return (
    <>
      <PageHeader title="New campaign" sub={fromName ? `Starting from “${fromName}” — change what should be different` : "Meta (Facebook and Instagram) — created paused unless you choose to start it"}>
        <Link className="btn-ghost" href="/campaigns">← Campaigns</Link>
      </PageHeader>
      <NewCampaignWizard accounts={accounts} initialAccount={initial} prefill={prefill} existingAds={existingAds}
        aiOn={(claudeEnabled() || openaiEnabled()) && canFeature(v, "general.ai_chat")} canApprove={canFeature(v, "actions.approvals")} approvalRequired={client.requireApproval} />
    </>
  );
}
