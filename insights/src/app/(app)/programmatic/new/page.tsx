import Link from "next/link";
import { redirect } from "next/navigation";
import { ProgrammaticForm } from "@/components/programmatic-form";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { accessWhere, canEdit, canFeature, requireModule } from "@/lib/tenancy";

export const metadata = { title: "New programmatic campaign" };

export default async function NewProgrammatic() {
  const v = await requireModule("programmatic");
  if (!canEdit(v) || !canFeature(v, "programmatic.create")) redirect("/programmatic");
  const accounts = await db.adAccount.findMany({ where: { platform: "DV360", enabled: true, connection: { clientId: v.clientId }, ...accessWhere(v.access) }, orderBy: { name: "asc" }, select: { id: true, name: true, currency: true } });
  const ids = accounts.map((a) => a.id);
  const [dests, assets] = await Promise.all([
    db.audienceDestination.findMany({ where: { accountId: { in: ids }, externalId: { not: "" }, status: { not: "paused" } }, select: { id: true, name: true, accountId: true } }),
    db.contentAsset.findMany({ where: { clientId: v.clientId, accountId: { in: ids }, status: "approved", creativeExternalId: { not: "" } }, select: { id: true, name: true, accountId: true, creativeExternalId: true } }),
  ]);
  return (
    <>
      <PageHeader title="New programmatic campaign" sub="Display & Video 360 — created paused">
        <Link className="btn-ghost" href="/programmatic">← Programmatic</Link>
      </PageHeader>
      {accounts.length ? <ProgrammaticForm accounts={accounts} audiences={dests} creatives={assets.map((a) => ({ id: a.id, name: a.name, accountId: a.accountId!, creativeId: a.creativeExternalId }))} /> : <div className="card text-sm">Connect a DV360 advertiser first.</div>}
    </>
  );
}
