"use server";

import { answer, type AskResult, type Suggestion, type Turn } from "@/lib/copilot";
import { db } from "@/lib/db";
import { canFeature, canUse, requireWorkspace } from "@/lib/tenancy";

export type { AskResult, Suggestion, Turn };

/** One question from the Ask AI page, answered for what this person may see. */
export async function askDataAction(question: string, history: Turn[], filters: { days?: string; from?: string; to?: string; company?: string }): Promise<AskResult> {
  const v = await requireWorkspace();
  if (!canFeature(v, "general.ai_chat")) return { ok: false, text: "Asking AI is switched off for your account." };
  return answer({ clientId: v.clientId, access: v.access, companyIds: v.access ? v.companyIds : null, customers: canUse(v, "customers") || canUse(v, "revenue") }, question, history, filters);
}

/** Adds a copilot suggestion to the team's to-do list (with its evidence link). */
export async function addSuggestionAction(sug: Suggestion): Promise<{ ok: boolean }> {
  const v = await requireWorkspace();
  if (!canFeature(v, "general.ai_chat") || v.role === "VIEWER") return { ok: false };
  const href = typeof sug.href === "string" && sug.href.startsWith("/") && !sug.href.startsWith("//") ? sug.href.slice(0, 300) : "";
  await db.followUp.create({ data: { clientId: v.clientId, kind: "copilot", title: String(sug.title ?? "").slice(0, 160) || "Suggestion", detail: String(sug.detail ?? "").slice(0, 600), evidence: href ? [{ label: "Evidence", href }] : [], source: "copilot", createdById: v.id } });
  return { ok: true };
}
