import "server-only";
import { askClaude, claudeEnabled } from "@/lib/claude";
import { ASK_SYSTEM, dataPack } from "@/lib/ask-data";
import { COPILOT_RULES, copilotPack } from "@/lib/copilot-data";
import { db } from "@/lib/db";
import { rangeFromParams } from "@/lib/dates";
import { askOpenAI, openaiEnabled } from "@/lib/openai";
import { accessWhere, type Access } from "@/lib/tenancy";

export type Turn = { role: "user" | "assistant"; text: string };
import { splitTodos, type Suggestion } from "@/lib/copilot-todos";
export type { Suggestion };
export type AskResult = { ok: boolean; text: string; by?: string; suggestions?: Suggestion[] };

export type AskWho = { clientId: string; access: Access | null; companyIds: string[] | null; customers: boolean };

/**
 * One question about the asker's own data. The data sent to the AI is built
 * here, for what this person (or API key) may see — the model never reads the
 * database itself, and no customer names or contact details are included.
 */
export async function answer(who: AskWho, question: string, history: Turn[], filters: { days?: string; from?: string; to?: string; company?: string }): Promise<AskResult> {
  const q = String(question ?? "").trim().slice(0, 1000);
  if (!q) return { ok: false, text: "Type a question." };
  const useClaude = claudeEnabled();
  if (!useClaude && !openaiEnabled()) return { ok: false, text: "No AI is connected. A Gildana admin can add a Claude or OpenAI key in Admin → Platforms." };

  const client = await db.client.findUniqueOrThrow({ where: { id: who.clientId }, select: { name: true, reportingCurrency: true, defaultDays: true } });
  const company = filters.company && (!who.companyIds || who.companyIds.includes(filters.company)) ? filters.company : undefined;
  const companyName = company ? (await db.company.findFirst({ where: { id: company, clientId: who.clientId }, select: { name: true } }))?.name : undefined;
  const accountIds = (await db.adAccount.findMany({ where: { connection: { clientId: who.clientId }, enabled: true, ...accessWhere(who.access), ...(companyName ? { companyId: company } : {}) }, select: { id: true } })).map((a) => a.id);
  const range = rangeFromParams({ days: filters.days, from: filters.from, to: filters.to }, client.defaultDays);
  const ads = await dataPack({ accountIds, currency: client.reportingCurrency }, range, { workspace: client.name, filters: companyName ? `company: ${companyName}` : "all companies" });
  // The copilot side (CRM outcomes, audiences, experiments, WhatsApp, models) for people who can see it.
  const copilot = who.customers ? await copilotPack({ clientId: who.clientId, companyIds: company ? [company] : who.companyIds }, range, client.reportingCurrency, accountIds).catch(() => null) : null;
  const data = copilot ? { ...ads, customers_and_revenue: copilot } : ads;

  const past = (Array.isArray(history) ? history : []).slice(-6).map((t) => `${t.role === "user" ? "Question" : "Answer"}: ${String(t.text).slice(0, 1500)}`).join("\n\n");
  const prompt = `data:\n${JSON.stringify(data)}\n\n${past ? `Earlier in this conversation:\n${past}\n\n` : ""}Question: ${q}`;
  const system = ASK_SYSTEM + (copilot ? COPILOT_RULES : "");
  try {
    if (useClaude) {
      const r = await askClaude({ system, prompt, effort: "medium", maxTokens: 4000 });
      return r.refused ? { ok: false, text: "Claude declined to answer this question." } : { ok: true, by: "Claude", ...splitTodos(r.text) };
    }
    return { ok: true, by: "OpenAI", ...splitTodos(await askOpenAI({ system, prompt, json: false })) };
  } catch (e) {
    return { ok: false, text: `The AI could not answer: ${(e as Error).message.slice(0, 300)}` };
  }
}
