"use server";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule, requireWorkspace } from "@/lib/tenancy";
import { evaluateAudience } from "@/modules/audiences/evaluate";
import { importFromAds } from "@/modules/personalise/assets";
import { audienceForMessage, FOLLOW_UP, planWorkspace } from "@/modules/personalise/plan";
import { MESSAGE_LABEL, MESSAGE_STAGES, type ActionKey, type MessageStage } from "@/modules/personalise/rules";

async function log(clientId: string, userId: string, action: string, target: string, detail: Record<string, unknown> = {}) {
  await db.auditLog.create({ data: { clientId, userId, action, target, detail: JSON.parse(JSON.stringify(detail)) } });
}

async function librarian() {
  const v = await requireModule("creatives");
  if (!canEdit(v) || !canFeature(v, "creatives.library")) throw new Error("You can't manage the creative library.");
  return v;
}

export async function importAssetsAction() {
  const v = await librarian();
  const r = await importFromAds(v.clientId);
  await log(v.clientId, v.id, "library.import", v.clientId, r);
  revalidatePath("/creatives/library");
}

/** Saves tags and/or approves / rejects one creative (each button posts to its own action). */
export async function approveAssetAction(form: FormData) { await reviewAsset(form, "approved"); }
export async function rejectAssetAction(form: FormData) { await reviewAsset(form, "rejected"); }
export async function saveAssetAction(form: FormData) { await reviewAsset(form, null); }

async function reviewAsset(form: FormData, to: "approved" | "rejected" | null) {
  const v = await librarian();
  const a = await db.contentAsset.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}) } });
  const stage = String(form.get("stage") ?? a.stage);
  const status = to ?? a.status;
  const projectId = form.has("projectId") ? String(form.get("projectId") || "") || null : a.projectId;
  if (projectId && !(await db.project.findFirst({ where: { id: projectId, clientId: v.clientId } }))) throw new Error("Project not found.");
  await db.contentAsset.update({
    where: { id: a.id },
    data: {
      stage: (MESSAGE_STAGES as readonly string[]).includes(stage) ? stage : a.stage, projectId,
      language: ["ar", "en", ""].includes(String(form.get("language") ?? a.language)) ? String(form.get("language") ?? a.language) : a.language,
      unitType: String(form.get("unitType") ?? a.unitType).slice(0, 40), notes: String(form.get("notes") ?? a.notes).slice(0, 500),
      ...(status !== a.status && ["draft", "approved", "rejected"].includes(status) ? { status, reviewedById: v.id, reviewedAt: new Date() } : {}),
    },
  });
  if (status !== a.status) await log(v.clientId, v.id, `library.${status}`, a.id);
  revalidatePath("/creatives/library");
}

// ───────── next best actions ─────────

export async function messageAudienceAction(form: FormData) {
  const v = await requireModule("customers");
  if (!canEdit(v) || !canFeature(v, "customers.audiences")) throw new Error("You can't create audiences.");
  const m = String(form.get("message")) as MessageStage;
  if (!(MESSAGE_STAGES as readonly string[]).includes(m)) throw new Error("Unknown message.");
  const a = await db.audience.create({
    data: { clientId: v.clientId, companyId: v.access ? v.companyIds[0] ?? null : null, name: `Next best: ${MESSAGE_LABEL[m]}`, description: "People whose next best action is this ad message (Customers → Next actions).", rule: audienceForMessage(m) as unknown as Prisma.InputJsonValue, template: `nba:${m}`, createdById: v.id },
  });
  await evaluateAudience(a.id);
  redirect(`/customers/audiences/${a.id}`);
}

/** Puts "call / answer / re-book these people" on the team's to-do list, with the reasons. */
export async function followUpAction(form: FormData) {
  const v = await requireModule("customers");
  if (!canEdit(v)) throw new Error("Read-only.");
  const action = String(form.get("action")) as ActionKey;
  const title = FOLLOW_UP[action];
  if (!title) throw new Error("This action isn't a follow-up.");
  const plan = (await planWorkspace(v.clientId, v.access ? v.companyIds : null)).filter((p) => p.action === action).sort((a, b) => b.priority - a.priority || (b.purchaseProb ?? 0) - (a.purchaseProb ?? 0)).slice(0, 200);
  if (!plan.length) throw new Error("Nobody needs this right now.");
  const f = await db.followUp.create({
    data: {
      clientId: v.clientId, kind: action, title: `${title} (${plan.length})`, customerIds: plan.map((p) => p.id), createdById: v.id, source: "next-actions",
      detail: plan.slice(0, 5).map((p) => `${p.name || "Unnamed"}: ${p.why.join(", ")}`).join("\n"),
      evidence: [{ label: "Next actions", href: `/customers/next-actions?action=${action}` }],
    },
  });
  await log(v.clientId, v.id, "followup.create", f.id, { action, people: plan.length });
  redirect("/actions");
}

export async function followUpStatusAction(form: FormData) {
  const v = await requireWorkspace();
  if (!canEdit(v)) throw new Error("Read-only.");
  const status = form.get("status") === "dismissed" ? "dismissed" : "done";
  await db.followUp.updateMany({ where: { id: String(form.get("id")), clientId: v.clientId, status: "open" }, data: { status, decidedById: v.id, decidedAt: new Date() } });
  revalidatePath("/actions");
}
