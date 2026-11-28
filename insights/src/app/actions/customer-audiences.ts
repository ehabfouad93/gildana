"use server";

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { encrypt, randomToken } from "@/lib/crypto";
import { canEdit, canFeature, canSeeCompany, requireModule, type Viewer } from "@/lib/tenancy";
import { addDestination, syncDestination } from "@/modules/activation/sync";
import { evaluateAudience, previewRule } from "@/modules/audiences/evaluate";
import { parseRule, referencedAudiences } from "@/modules/audiences/rules";
import { templateByKey } from "@/modules/audiences/templates";
import { ingestCrm } from "@/modules/crm/ingest";
import { loadDemoCrm } from "@/modules/crm/demo";
import { scoreClient, trainClient } from "@/modules/predict/run";
import { parseCsv, type Mapping } from "@/modules/crm/mapping";
import { OUTCOMES } from "@/modules/conversions/send";
import { activateJourney, createJourney, pauseJourney, trackJourney } from "@/modules/journeys/journeys";

type V = Viewer & { clientId: string };

async function can(f: "customers.audiences" | "customers.activate" | "customers.crm"): Promise<V> {
  const v = await requireModule("customers");
  if (!canEdit(v) || !canFeature(v, f)) throw new Error("You don't have this permission.");
  return v;
}
async function log(v: V, action: string, target: string, detail: Record<string, unknown> = {}) {
  await db.auditLog.create({ data: { clientId: v.clientId, userId: v.id, action, target, detail: JSON.parse(JSON.stringify(detail)) } });
}
const company = (v: V, id: FormDataEntryValue | null) => {
  const c = String(id ?? "") || null;
  if (c && !canSeeCompany(v, c)) throw new Error("Company not found.");
  if (!c && v.access) throw new Error("Choose one of your companies.");
  return c;
};

// ───────── audiences ─────────

export type Preview = { ok: boolean; size?: number; sample?: { id: string; name: string; stage: string }[]; error?: string };

export async function previewAudienceAction(ruleJson: string, companyId: string): Promise<Preview> {
  const v = await requireModule("customers");
  try {
    const co = companyId && canSeeCompany(v, companyId) ? companyId : v.access ? v.companyIds[0] ?? "-" : null;
    const r = await previewRule(v.clientId, co, JSON.parse(ruleJson));
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveAudienceAction(form: FormData) {
  const v = await can("customers.audiences");
  const id = String(form.get("id") ?? "");
  const name = String(form.get("name") ?? "").trim().slice(0, 100);
  if (!name) throw new Error("Name the audience.");
  const rule = parseRule(JSON.parse(String(form.get("rule") ?? "{}")));
  const refs = referencedAudiences(rule);
  if (id && refs.includes(id)) throw new Error("An audience can't refer to itself.");
  if (refs.length && (await db.audience.count({ where: { id: { in: refs }, clientId: v.clientId } })) !== new Set(refs).size) throw new Error("A referenced audience doesn't exist.");
  const data = {
    name, description: String(form.get("description") ?? "").slice(0, 500), rule: rule as unknown as Prisma.InputJsonValue, companyId: company(v, form.get("companyId")),
    consentPurpose: ["ads", "marketing"].includes(String(form.get("consentPurpose"))) ? String(form.get("consentPurpose")) : "ads",
  };
  const a = id
    ? await db.audience.update({ where: { id: (await db.audience.findFirstOrThrow({ where: { id, clientId: v.clientId } })).id }, data })
    : await db.audience.create({ data: { ...data, clientId: v.clientId, template: String(form.get("template") ?? ""), createdById: v.id } });
  await evaluateAudience(a.id);
  await log(v, id ? "audience.update" : "audience.create", a.id, { name });
  revalidatePath("/customers/audiences");
  redirect(`/customers/audiences/${a.id}`);
}

export async function newFromTemplateAction(form: FormData) {
  const v = await can("customers.audiences");
  const t = templateByKey(String(form.get("template")));
  if (!t) throw new Error("Unknown template.");
  const projectId = String(form.get("projectId") ?? "") || undefined;
  if (t.needsProject && !(projectId && (await db.project.findFirst({ where: { id: projectId, clientId: v.clientId } })))) throw new Error("Choose a project first (Customers → Projects).");
  const project = projectId ? await db.project.findUnique({ where: { id: projectId } }) : null;
  const a = await db.audience.create({
    data: { clientId: v.clientId, companyId: v.access ? v.companyIds[0] ?? null : null, name: project ? `${t.name} — ${project.name}` : t.name, description: t.why, rule: t.rule(projectId) as unknown as Prisma.InputJsonValue, template: t.key, createdById: v.id },
  });
  await evaluateAudience(a.id);
  await log(v, "audience.create", a.id, { template: t.key });
  redirect(`/customers/audiences/${a.id}`);
}

export async function audienceStatusAction(form: FormData) {
  const v = await can("customers.audiences");
  const a = await db.audience.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId } });
  if (form.get("op") === "delete") {
    if (await db.audienceDestination.count({ where: { audienceId: a.id, status: { not: "paused" } } })) throw new Error("Stop its ad-account syncs first.");
    await db.audience.delete({ where: { id: a.id } });
    await log(v, "audience.delete", a.id, { name: a.name });
    redirect("/customers/audiences");
  }
  await db.audience.update({ where: { id: a.id }, data: { status: a.status === "active" ? "paused" : "active" } });
  if (a.status !== "active") await evaluateAudience(a.id);
  revalidatePath(`/customers/audiences/${a.id}`);
}

export async function evaluateNowAction(form: FormData) {
  const v = await requireModule("customers");
  const a = await db.audience.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId } });
  await evaluateAudience(a.id);
  revalidatePath(`/customers/audiences/${a.id}`);
}

export async function addDestinationAction(form: FormData) {
  const v = await can("customers.activate");
  const a = await db.audience.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId } });
  const d = await addDestination(v.clientId, a.id, String(form.get("accountId")), v.id);
  await syncDestination(d.id);
  await log(v, "audience.activate", a.id, { account: d.accountId, platform: d.platform });
  revalidatePath(`/customers/audiences/${a.id}`);
}

export async function destinationAction(form: FormData) {
  const v = await can("customers.activate");
  const d = await db.audienceDestination.findFirstOrThrow({ where: { id: String(form.get("id")), audience: { clientId: v.clientId } } });
  const op = String(form.get("op"));
  if (op === "sync") { await db.audienceDestination.update({ where: { id: d.id }, data: { status: "pending" } }); await syncDestination(d.id); }
  if (op === "pause") await db.audienceDestination.update({ where: { id: d.id }, data: { status: "paused" } });
  if (op === "resume") { await db.audienceDestination.update({ where: { id: d.id }, data: { status: "pending", nextSyncAt: new Date() } }); await syncDestination(d.id); }
  await log(v, `destination.${op}`, d.id);
  revalidatePath(`/customers/audiences/${d.audienceId}`);
}

export async function activationConsentAction(form: FormData) {
  const v = await can("customers.activate");
  if (v.role !== "OWNER" && !v.isGildana) throw new Error("Only owners change this.");
  const mode = form.get("mode") === "strict" ? "strict" : "leads_ok";
  await db.client.update({ where: { id: v.clientId }, data: { activationConsent: mode } });
  await db.audienceDestination.updateMany({ where: { audience: { clientId: v.clientId }, status: { not: "paused" } }, data: { nextSyncAt: new Date() } });
  await log(v, "activation.consent_mode", v.clientId, { mode });
  revalidatePath("/customers/audiences");
}

// ───────── journeys ─────────

export async function createJourneyAction(form: FormData) {
  const v = await can("customers.audiences");
  const j = await createJourney(v.clientId, company(v, form.get("companyId")), String(form.get("template")), String(form.get("projectId") ?? "") || undefined, v.id);
  await log(v, "journey.create", j.id, { template: j.template });
  redirect(`/customers/journeys/${j.id}`);
}

export async function activateJourneyAction(form: FormData) {
  const v = await can("customers.activate");
  const id = String(form.get("id"));
  await activateJourney(v.clientId, id, String(form.get("accountId")), v.id);
  await log(v, "journey.activate", id, { account: String(form.get("accountId")) });
  revalidatePath(`/customers/journeys/${id}`);
}

export async function journeyStatusAction(form: FormData) {
  const v = await can("customers.activate");
  const id = String(form.get("id"));
  if (form.get("op") === "pause") await pauseJourney(v.clientId, id);
  else {
    const j = await db.journey.findFirstOrThrow({ where: { id, clientId: v.clientId } });
    if (!j.accountId) throw new Error("Activate it with an ad account first.");
    await activateJourney(v.clientId, id, j.accountId, v.id);
  }
  await trackJourney(id);
  await log(v, `journey.${form.get("op")}`, id);
  revalidatePath(`/customers/journeys/${id}`);
}

// ───────── CRM ─────────

export type CrmResult = { ok: boolean; message: string; secret?: string; url?: string };

export async function addCrmAction(_: CrmResult | null, form: FormData): Promise<CrmResult> {
  try {
    const v = await can("customers.crm");
    const name = String(form.get("name") ?? "").trim().slice(0, 60);
    if (!name) return { ok: false, message: "Name the connection (e.g. “Revenect”)." };
    const kind = form.get("kind") === "revenect" ? "revenect" : "webhook";
    const secret = randomToken(24);
    const c = await db.crmConnection.create({ data: { clientId: v.clientId, companyId: company(v, form.get("companyId")), kind, name, secretEnc: encrypt(secret), createdById: v.id } });
    await log(v, "crm.create", c.id, { kind });
    revalidatePath("/customers/crm");
    return { ok: true, message: `“${name}” is ready. Give your CRM this URL and secret — the secret isn't shown again.`, secret, url: `/api/v1/integrations/crm/${c.id}/webhook` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function saveCrmMappingAction(form: FormData) {
  const v = await can("customers.crm");
  const c = await db.crmConnection.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId } });
  const fields: Record<string, string> = {};
  for (const [k, val] of form.entries()) if (k.startsWith("f_") && String(val).trim()) fields[k.slice(2)] = String(val).trim();
  const stages: Record<string, string> = {};
  for (const line of String(form.get("stages") ?? "").split("\n")) {
    const [from, to] = line.split("=").map((x) => x?.trim());
    if (from && to) stages[from.toLowerCase()] = to;
  }
  await db.crmConnection.update({ where: { id: c.id }, data: { mapping: { fields, stages } as unknown as Prisma.InputJsonValue, active: form.get("active") !== "off" } });
  await log(v, "crm.mapping", c.id);
  revalidatePath("/customers/crm");
}

export type ImportResult = { ok: boolean; message: string; preview?: Record<string, string>[]; columns?: string[] };

/** CSV of historical leads / stages / sales. "preview" shows the first rows; "import" records them through the CRM mapping. */
export async function importCsvAction(_: ImportResult | null, form: FormData): Promise<ImportResult> {
  try {
    const v = await can("customers.crm");
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) return { ok: false, message: "Choose a CSV file." };
    if (file.size > 10_000_000) return { ok: false, message: "Up to 10 MB per file — split bigger exports." };
    const rows = parseCsv(await file.text());
    if (!rows.length) return { ok: false, message: "No rows found (the first line must be the column names)." };
    const columns = Object.keys(rows[0]);
    if (form.get("op") !== "import") return { ok: true, message: `${rows.length} rows, ${columns.length} columns. Map the columns below, then import.`, preview: rows.slice(0, 5), columns };
    const fields: Mapping["fields"] = {};
    for (const [k, val] of form.entries()) if (k.startsWith("f_") && String(val)) fields[k.slice(2) as keyof Mapping["fields"]] = String(val);
    // Imports go through a CSV connection of their own, so their history and mapping stay separate.
    const conn = await db.crmConnection.findFirst({ where: { clientId: v.clientId, kind: "csv" } }) ?? await db.crmConnection.create({ data: { clientId: v.clientId, companyId: company(v, form.get("companyId")), kind: "csv", name: "CSV imports", secretEnc: encrypt(randomToken(24)), createdById: v.id } });
    await db.crmConnection.update({ where: { id: conn.id }, data: { mapping: { fields, stages: {} } } });
    let accepted = 0, duplicates = 0, failed = 0;
    for (let i = 0; i < Math.min(rows.length, 20_000); i += 500) {
      const r = await ingestCrm(conn.id, rows.slice(i, i + 500));
      accepted += r.accepted; duplicates += r.duplicates; failed += r.failed.length;
    }
    await log(v, "crm.import", conn.id, { rows: rows.length, accepted, duplicates, failed });
    revalidatePath("/customers");
    return { ok: true, message: `Imported ${accepted} records${duplicates ? `, ${duplicates} already there` : ""}${failed ? `, ${failed} skipped (no CRM ID, phone or email)` : ""}.${rows.length > 20_000 ? " Only the first 20,000 rows were read." : ""}` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

// ───────── offline conversions ─────────

export async function saveConversionAction(form: FormData) {
  const v = await can("customers.crm");
  const acc = await db.adAccount.findFirstOrThrow({ where: { id: String(form.get("accountId")), connection: { clientId: v.clientId } } });
  const destination = String(form.get("destination") ?? "").trim();
  if (!destination) throw new Error(acc.platform === "META" ? "Enter the pixel / dataset id." : acc.platform === "GOOGLE" ? "Enter the conversion action (customers/…/conversionActions/…)." : "Enter the TikTok event source id.");
  const events: Record<string, string> = {};
  for (const o of OUTCOMES) { const n = String(form.get(`e_${o}`) ?? "").trim(); if (n) events[o] = n.slice(0, 60); }
  if (!["META", "GOOGLE", "TIKTOK"].includes(acc.platform)) throw new Error("Offline conversions work for Meta, Google and TikTok accounts.");
  await db.conversionSetting.upsert({
    where: { accountId_destination: { accountId: acc.id, destination } },
    update: { events, enabled: true },
    create: { clientId: v.clientId, accountId: acc.id, platform: acc.platform, destination, events },
  });
  await log(v, "conversions.save", acc.id, { destination, events: Object.keys(events) });
  revalidatePath("/customers/crm");
}

export async function toggleConversionAction(form: FormData) {
  const v = await can("customers.crm");
  const s = await db.conversionSetting.findFirstOrThrow({ where: { id: String(form.get("id")), clientId: v.clientId } });
  await db.conversionSetting.update({ where: { id: s.id }, data: { enabled: !s.enabled } });
  revalidatePath("/customers/crm");
}

/** Demo workspaces: CRM history, then the prediction table trained on it. */
export async function loadDemoCrmAction() {
  const v = await can("customers.crm");
  const r = await loadDemoCrm(v.clientId);
  const { cells } = await trainClient(v.clientId);
  await scoreClient(v.clientId, cells);
  await log(v, "crm.demo_history", v.clientId, r);
  revalidatePath("/customers");
  revalidatePath("/customers/crm");
}

/** Re-learns the next-step table now (it also runs nightly). */
export async function retrainAction() {
  const v = await can("customers.crm");
  const { cells } = await trainClient(v.clientId);
  await scoreClient(v.clientId, cells);
  revalidatePath("/customers/crm");
}
