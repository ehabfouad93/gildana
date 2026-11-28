"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { propose } from "@/lib/proposals";
import { accessWhere, canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { createDspCampaign, type DspCampaignSpec } from "@/modules/dsp/create";
import { enqueueSync } from "@/lib/jobs";
import { lastNDays, ymd } from "@/lib/dates";

/** Pause / resume suggestions for DSP campaigns and line items go to the To-do list, where someone applies them. */
export async function proposeDspAction(form: FormData) {
  const v = await requireModule("programmatic");
  if (!canEdit(v)) throw new Error("Read-only.");
  const level = form.get("level") === "ADSET" ? "ADSET" : "CAMPAIGN";
  const id = String(form.get("id"));
  const kind = form.get("kind") === "start" ? "start" : "pause";
  const e = level === "ADSET"
    ? await db.adSet.findFirst({ where: { id, account: { connection: { clientId: v.clientId }, ...accessWhere(v.access) } }, select: { id: true, name: true, accountId: true } })
    : await db.campaign.findFirst({ where: { id, account: { connection: { clientId: v.clientId }, ...accessWhere(v.access) } }, select: { id: true, name: true, accountId: true } });
  if (!e) throw new Error("Not found.");
  await propose([{ clientId: v.clientId, accountId: e.accountId, kind, level, entityId: e.id, entityName: e.name, reason: `Requested from the Programmatic page by ${v.name || v.email}.`, source: "user", priority: 50 }]);
  redirect("/actions");
}

export type CreateResult = { ok: boolean; message: string };

export async function createProgrammaticAction(_: CreateResult | null, form: FormData): Promise<CreateResult> {
  const v = await requireModule("programmatic");
  if (!canEdit(v) || !canFeature(v, "programmatic.create")) return { ok: false, message: "You can't create programmatic campaigns." };
  const client = await db.client.findUniqueOrThrow({ where: { id: v.clientId }, select: { requireApproval: true } });
  if (client.requireApproval) return { ok: false, message: "This workspace requires client approval for new campaigns — create it in DV360 and share it for approval there." };
  const account = await db.adAccount.findFirst({ where: { id: String(form.get("accountId")), connection: { clientId: v.clientId }, ...accessWhere(v.access) }, include: { connection: true } });
  if (!account) return { ok: false, message: "Choose an advertiser." };
  const dest = async (id: string) => (id ? (await db.audienceDestination.findFirst({ where: { id, accountId: account.id, externalId: { not: "" } } }))?.externalId : undefined);
  const spec: DspCampaignSpec = {
    name: String(form.get("name") ?? "").trim().slice(0, 200), goal: (["awareness", "traffic", "conversions"].includes(String(form.get("goal"))) ? form.get("goal") : "awareness") as DspCampaignSpec["goal"],
    budget: Number(form.get("budget")), cpm: Number(form.get("cpm")), start: String(form.get("start") ?? ""), end: String(form.get("end") ?? ""),
    includeAudienceId: await dest(String(form.get("include") ?? "")), excludeAudienceId: await dest(String(form.get("exclude") ?? "")),
    creativeIds: form.getAll("creative").map(String).filter(Boolean).slice(0, 20),
  };
  try {
    const r = await createDspCampaign(account, spec);
    await db.auditLog.create({ data: { clientId: v.clientId, userId: v.id, action: "programmatic.create", target: r.campaignExternalId, detail: { account: account.id, name: spec.name } } });
    if (!account.connection.isDemo) await enqueueSync(account.id, lastNDays(7).from, ymd(new Date()));
    return { ok: true, message: r.note };
  } catch (e) {
    return { ok: false, message: (e as Error).message.slice(0, 500) };
  }
}
