import Link from "next/link";
import { notFound } from "next/navigation";
import { activateJourneyAction, journeyStatusAction } from "@/app/actions/customer-audiences";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { accessWhere, canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { SUPPORTED } from "@/modules/activation/adapters";
import { describe, parseRule } from "@/modules/audiences/rules";
import type { Step } from "@/modules/journeys/journeys";
import { approvedFor } from "@/modules/personalise/assets";
import { MESSAGE_LABEL, type MessageStage } from "@/modules/personalise/rules";

export const metadata = { title: "Journey" };

export default async function JourneyPage({ params }: { params: Promise<{ id: string }> }) {
  const v = await requireModule("customers");
  const { id } = await params;
  const j = await db.journey.findFirst({ where: { id, clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) } });
  if (!j) notFound();
  const steps = j.steps as unknown as Step[];
  const activate = canEdit(v) && canFeature(v, "customers.activate");
  const [auds, projects, accounts, counts, moved, exited] = await Promise.all([
    db.audience.findMany({ where: { journeyId: j.id }, include: { destinations: true } }),
    db.project.findMany({ where: { clientId: v.clientId }, select: { id: true, name: true } }),
    db.adAccount.findMany({ where: { connection: { clientId: v.clientId }, enabled: true, platform: { in: SUPPORTED }, ...accessWhere(v.access) }, orderBy: [{ platform: "asc" }, { name: "asc" }], select: { id: true, name: true, platform: true } }),
    db.journeyEnrollment.groupBy({ by: ["step"], where: { journeyId: j.id, exitedAt: null }, _count: true }),
    db.journeyEnrollment.count({ where: { journeyId: j.id, stepAt: { gte: new Date(Date.now() - 7 * 864e5) }, exitedAt: null } }),
    db.journeyEnrollment.count({ where: { journeyId: j.id, exitedAt: { not: null } } }),
  ]);
  const names = { projects: Object.fromEntries(projects.map((p) => [p.id, p.name])), audiences: {} };
  const audOf = (key: string) => auds.find((a) => a.template === `journey:${key}`);
  const exit = audOf("exit");
  const exitDest = (accountId: string) => exit?.destinations.find((d) => d.accountId === accountId);
  // The library message each step needs, and its approved creatives (for this project and ad account first).
  const MESSAGE: Record<string, MessageStage> = { awareness: "awareness", features: "features", units: "units", pricing: "pricing", visit: "visit", rebook: "visit", referral: "owner" };
  const projectOf = (s: Step) => JSON.stringify(s.rule).match(/"projectId":"([^"]+)"/)?.[1] ?? null;
  const creatives = new Map(await Promise.all(steps.map(async (s) => [s.key, MESSAGE[s.key] ? await approvedFor(v.clientId, MESSAGE[s.key], projectOf(s), j.accountId, 3) : []] as const)));

  return (
    <>
      <PageHeader title={j.name} sub={j.status === "active" ? `Active · ${moved} people moved step in the last 7 days · ${exited} left (booked, bought or lost)` : "Draft — activate to create its audiences and keep them in sync"}>
        <Link className="btn-ghost" href="/customers/journeys">← Journeys</Link>
      </PageHeader>
      <CustomersNav active="/customers/journeys" />

      <ol className="mb-4 space-y-3">
        {steps.map((s, i) => {
          const a = audOf(s.key);
          const meta = a?.destinations.find((d) => d.platform === "META" && d.externalId);
          const ex = meta ? exitDest(meta.accountId) : undefined;
          return (
            <li key={s.key} className="card text-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-semibold">{i + 1}. {s.name}</div>
                  <div className="mt-0.5">{s.message}</div>
                  <div className="text-xs text-muted">Creatives: {s.creativeHint} · up to {s.frequencyPerWeek} times a week</div>
                  <div className="mt-1 max-w-3xl text-xs text-muted">Who: {describe(parseRule(s.rule), names)}{i < steps.length - 1 ? " — and not yet in a later step" : ""}</div>
                </div>
                <div className="text-end">
                  <div className="text-2xl font-semibold tabular-nums">{(counts.find((c) => c.step === i)?._count ?? a?.size ?? 0).toLocaleString()}</div>
                  <div className="text-xs text-muted">people now</div>
                </div>
              </div>
              {MESSAGE[s.key] && (
                <div className="mt-2 text-xs">
                  {creatives.get(s.key)?.length
                    ? <>Approved creatives ({MESSAGE_LABEL[MESSAGE[s.key]]}): {creatives.get(s.key)!.map((c) => c.name).join(" · ")}</>
                    : <span className="text-muted">No approved “{MESSAGE_LABEL[MESSAGE[s.key]]}” creative yet — <Link className="underline" href={`/creatives/library?stage=${MESSAGE[s.key]}`}>tag and approve some</Link>.</span>}
                </div>
              )}
              {a && (
                <div className="mt-2 flex flex-wrap gap-3 text-xs">
                  <Link className="hover:underline" href={`/customers/audiences/${a.id}`}>Audience and members</Link>
                  {a.destinations.map((d) => <span key={d.id} className={d.status === "error" ? "text-bad" : "text-muted"}>{d.platform}: {d.status === "ok" ? `sent ${d.sentCount}` : d.status === "error" ? `⚠ ${d.lastError}` : d.status}</span>)}
                  {a.destinations.filter((d) => d.platform !== "META" && d.externalId).map((d) => <span key={`use-${d.id}`}>In {d.platform === "GOOGLE" ? "Google Ads" : "TikTok Ads Manager"}, target the list “{d.name}” and exclude “{exit?.destinations.find((x) => x.accountId === d.accountId)?.name ?? "the exit list"}”.</span>)}
                  {meta && activate && <Link className="text-accent hover:underline" href={`/campaigns/new?account=${meta.accountId}&include=${meta.id}${ex ? `&exclude=${ex.id}` : ""}${creatives.get(s.key)?.length ? `&assets=${creatives.get(s.key)!.map((c) => c.id).join(",")}` : ""}&name=${encodeURIComponent(`${j.name} · ${s.name}`)}`}>Create the ad set for this step →</Link>}
                </div>
              )}
            </li>
          );
        })}
        <li className="card border-rose-200 text-sm">
          <div className="font-semibold">Exit</div>
          <div className="text-xs text-muted">{j.exitRule ? describe(parseRule(j.exitRule), names) : "—"} — synced as an exclusion list, added to every step&apos;s ad set.</div>
          {exit && <Link className="text-xs hover:underline" href={`/customers/audiences/${exit.id}`}>{exit.size.toLocaleString()} people</Link>}
        </li>
      </ol>

      {activate && (
        <div className="card text-sm">
          {j.status !== "active" ? (
            <form action={activateJourneyAction} className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="id" value={j.id} />
              <label><span className="mb-1 block text-xs text-muted">Ad account</span><select className="input" name="accountId" defaultValue={j.accountId ?? undefined}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.platform} · {a.name}</option>)}</select></label>
              <button className="btn">{j.activatedAt ? "Re-activate" : "Activate"}</button>
              <p className="w-full text-xs text-muted">Creates one audience per step plus the exit list and keeps them synced to this ad account. No ads are created or changed — you create each step&apos;s ad set from the link on the step (with approvals if your workspace needs them).</p>
            </form>
          ) : (
            <form action={journeyStatusAction}><input type="hidden" name="id" value={j.id} /><input type="hidden" name="op" value="pause" /><button className="btn-ghost">Pause the journey (stops updating its audiences)</button></form>
          )}
        </div>
      )}
    </>
  );
}
