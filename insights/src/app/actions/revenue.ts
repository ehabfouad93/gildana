"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { evaluateAudience } from "@/modules/audiences/evaluate";
import { syncDestination } from "@/modules/activation/sync";
import { isDemoClient, loadDemoWhatsApp } from "@/modules/crm/demo";
import { rebuildAttribution } from "@/modules/revenue/build";
import { METRICS } from "@/modules/revenue/experiments";
import { trainWorkspace } from "@/modules/ml/train";
import { forgetModels, scoreWorkspace } from "@/modules/ml/score";

async function log(clientId: string, userId: string, action: string, target: string, detail: Record<string, unknown> = {}) {
  await db.auditLog.create({ data: { clientId, userId, action, target, detail: JSON.parse(JSON.stringify(detail)) } });
}

export async function rebuildAttributionAction() {
  const v = await requireModule("revenue");
  if (!canEdit(v)) throw new Error("Read-only.");
  await rebuildAttribution(v.clientId);
  revalidatePath("/revenue");
}

export async function createExperimentAction(form: FormData) {
  const v = await requireModule("revenue");
  if (!canEdit(v) || !canFeature(v, "revenue.experiments")) throw new Error("You can't create experiments.");
  const a = await db.audience.findFirstOrThrow({ where: { id: String(form.get("audienceId")), clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) } });
  const metric = String(form.get("metric"));
  if (!(METRICS as readonly string[]).includes(metric)) throw new Error("Choose what to measure.");
  const pct = Math.min(50, Math.max(5, Math.round(Number(form.get("holdoutPct")) || 10)));
  if (await db.experiment.count({ where: { audienceId: a.id, status: "running" } })) throw new Error("This audience already has a running experiment.");
  const e = await db.experiment.create({ data: { clientId: v.clientId, audienceId: a.id, name: String(form.get("name") || `${a.name} — holdout ${pct}%`).slice(0, 120), holdoutPct: pct, metric, createdById: v.id } });
  // The holdout leaves the ad platforms on the next sync — now, so the test starts clean.
  await evaluateAudience(a.id);
  for (const d of await db.audienceDestination.findMany({ where: { audienceId: a.id, status: { not: "paused" } }, select: { id: true } })) await syncDestination(d.id);
  await log(v.clientId, v.id, "experiment.create", e.id, { audience: a.id, pct, metric });
  revalidatePath("/revenue/experiments");
}

export async function stopExperimentAction(form: FormData) {
  const v = await requireModule("revenue");
  if (!canEdit(v) || !canFeature(v, "revenue.experiments")) throw new Error("You can't stop experiments.");
  const e = await db.experiment.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId, status: "running" } });
  await db.experiment.update({ where: { id: e.id }, data: { status: "stopped", endedAt: new Date() } });
  // The holdout goes back into the synced audience.
  for (const d of await db.audienceDestination.findMany({ where: { audienceId: e.audienceId, status: { not: "paused" } }, select: { id: true } })) await syncDestination(d.id);
  await log(v.clientId, v.id, "experiment.stop", e.id);
  revalidatePath("/revenue/experiments");
}

export async function loadDemoWhatsAppAction() {
  const v = await requireModule("customers");
  if (!canEdit(v) || !(await isDemoClient(v.clientId))) throw new Error("Demo workspaces only.");
  await loadDemoWhatsApp(v.clientId);
  revalidatePath("/customers/whatsapp");
}

/** Retrains every outcome model now (it also runs nightly) and rescores everyone. */
export async function retrainModelsAction() {
  const v = await requireModule("revenue");
  if (!canEdit(v)) throw new Error("Read-only.");
  await trainWorkspace(v.clientId);
  forgetModels(v.clientId);
  await scoreWorkspace(v.clientId);
  await log(v.clientId, v.id, "ml.retrain", v.clientId);
  revalidatePath("/revenue/models");
}
