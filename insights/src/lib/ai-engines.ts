import { askClaude, claudeEnabled } from "@/lib/claude";
import { fetchJson } from "@/lib/http";
import { openaiModel } from "@/lib/openai";
import { setting } from "@/lib/settings";

/**
 * The AI assistants the GEO "are we the answer?" checks ask. Each engine is
 * on when its API key is set in Admin → Platforms. Plain HTTPS, no SDKs.
 *
 * ChatGPT, Perplexity and Gemini follow their public HTTP APIs as documented
 * at the time of writing; the response is read defensively (several known
 * field layouts) and "Test engines" on the GEO page shows any mismatch.
 */

export type EngineAnswer = { text: string; sources: string[] };
export type Engine = { key: string; label: string; enabled: () => boolean; ask: (system: string, prompt: string) => Promise<EngineAnswer> };

const urls = (xs: unknown[]): string[] => [...new Set(xs.filter((x): x is string => typeof x === "string" && /^https?:\/\//.test(x)))];

// ───────── OpenAI (Responses API with web search) ─────────

type OpenAIResponse = {
  output_text?: string;
  output?: { type?: string; content?: { type?: string; text?: string; annotations?: { type?: string; url?: string }[] }[] }[];
  error?: { message?: string };
};

export function readOpenAI(res: OpenAIResponse): EngineAnswer {
  let text = "";
  const found: unknown[] = [];
  for (const item of res.output ?? []) {
    for (const c of item.content ?? []) {
      if (typeof c.text === "string" && (c.type === "output_text" || c.type === "text")) text += c.text;
      for (const a of c.annotations ?? []) found.push(a.url);
    }
  }
  return { text: (text || res.output_text || "").trim(), sources: urls(found) };
}

async function askOpenAIWeb(system: string, prompt: string): Promise<EngineAnswer> {
  const call = (tool: string) => fetchJson<OpenAIResponse>("https://api.openai.com/v1/responses", {
    method: "POST", tries: 1, timeoutMs: 180_000,
    headers: { Authorization: `Bearer ${setting("OPENAI_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: openaiModel(), instructions: system, input: prompt, tools: [{ type: tool }] }),
  });
  try {
    return readOpenAI(await call("web_search"));
  } catch (e) {
    // Accounts on the older tool name.
    if (/web_search|tool/i.test((e as Error).message)) return readOpenAI(await call("web_search_preview"));
    throw e;
  }
}

// ───────── Perplexity (chat completions, sources built in) ─────────

type PerplexityResponse = { choices?: { message?: { content?: string } }[]; citations?: unknown[]; search_results?: { url?: string }[] };

export function readPerplexity(res: PerplexityResponse): EngineAnswer {
  return { text: (res.choices?.[0]?.message?.content ?? "").replace(/\[\d+\]/g, "").trim(), sources: urls([...(res.citations ?? []), ...(res.search_results ?? []).map((s) => s.url)]) };
}

async function askPerplexity(system: string, prompt: string): Promise<EngineAnswer> {
  const res = await fetchJson<PerplexityResponse>("https://api.perplexity.ai/chat/completions", {
    method: "POST", tries: 1, timeoutMs: 120_000,
    headers: { Authorization: `Bearer ${setting("PERPLEXITY_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: setting("PERPLEXITY_MODEL") || "sonar", messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
  });
  return readPerplexity(res);
}

// ───────── Gemini (grounded with Google Search) ─────────

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string; domain?: string } }[] } }[];
};

export function readGemini(res: GeminiResponse): EngineAnswer {
  const c = res.candidates?.[0];
  const text = (c?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
  // Grounding URIs are Google redirect links; the title (or domain) carries the source site.
  const found = (c?.groundingMetadata?.groundingChunks ?? []).map((g) => {
    const host = g.web?.domain || g.web?.title || "";
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return `https://${host}`;
    return g.web?.uri && !/vertexaisearch|googleusercontent/.test(g.web.uri) ? g.web.uri : "";
  });
  return { text, sources: urls(found) };
}

async function askGemini(system: string, prompt: string): Promise<EngineAnswer> {
  const model = setting("GEMINI_MODEL") || "gemini-2.5-flash";
  const res = await fetchJson<GeminiResponse>(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", tries: 1, timeoutMs: 120_000,
    headers: { "x-goog-api-key": setting("GEMINI_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
  });
  return readGemini(res);
}

// ───────── the list ─────────

export const ENGINES: Engine[] = [
  { key: "claude_web", label: "Claude (web search)", enabled: claudeEnabled, ask: async (s, p) => { const r = await askClaude({ system: s, prompt: p, webSearch: true, effort: "low", maxTokens: 4000 }); return { text: r.refused ? "(declined)" : r.text, sources: r.sources }; } },
  { key: "claude", label: "Claude (model knowledge)", enabled: claudeEnabled, ask: async (s, p) => { const r = await askClaude({ system: s, prompt: p, effort: "low", maxTokens: 4000 }); return { text: r.refused ? "(declined)" : r.text, sources: [] }; } },
  { key: "chatgpt", label: "ChatGPT (web search)", enabled: () => !!setting("OPENAI_API_KEY"), ask: askOpenAIWeb },
  { key: "perplexity", label: "Perplexity", enabled: () => !!setting("PERPLEXITY_API_KEY"), ask: askPerplexity },
  { key: "gemini", label: "Gemini (Google Search)", enabled: () => !!setting("GEMINI_API_KEY"), ask: askGemini },
];

export const enabledEngines = () => ENGINES.filter((e) => e.enabled());
