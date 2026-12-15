import { describe, expect, it, vi } from "vitest";
import { botOf, logDay, parseAccessLog } from "@/lib/bot-log";
import { pageGeo, shareOfVoice } from "@/lib/geo";
import { analyzeHtml } from "@/lib/seo";
vi.mock("server-only", () => ({}));
const { readGemini, readOpenAI, readPerplexity } = await import("@/lib/ai-engines");

describe("AI bot visits from access logs", () => {
  const L = (ip: string, t: string, path: string, status: number, ua: string) => `${ip} - - [${t}] "GET ${path} HTTP/1.1" ${status} 512 "-" "${ua}"`;
  it("recognises bots by user agent, longest name first", () => {
    expect(botOf("Mozilla/5.0 AppleWebKit/537.36; compatible; ChatGPT-User/1.0; +https://openai.com/bot")).toBe("ChatGPT-User");
    expect(botOf("Mozilla/5.0 (compatible; Claude-SearchBot/1.0)")).toBe("Claude-SearchBot");
    expect(botOf("Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)")).toBe("ClaudeBot");
    expect(botOf("Mozilla/5.0 (Windows NT 10.0) Chrome/131")).toBeNull();
  });
  it("converts log times to UTC days", () => {
    expect(logDay("10/Oct/2026:23:30:00 -0200")).toBe("2026-10-11");
    expect(logDay("10/Oct/2026:01:00:00 +0300")).toBe("2026-10-09");
    expect(logDay("junk")).toBeNull();
  });
  it("tallies bot page hits per day, bot, path and status — only inside the site's section", () => {
    const t = parseAccessLog([
      L("1.2.3.4", "10/Oct/2026:10:00:00 +0000", "/project-x/units?a=1", 200, "GPTBot/1.1"),
      L("1.2.3.4", "10/Oct/2026:11:00:00 +0000", "/project-x/units", 200, "GPTBot/1.1"),
      L("1.2.3.5", "10/Oct/2026:12:00:00 +0000", "/project-x/gone", 404, "PerplexityBot/1.0"),
      L("1.2.3.6", "10/Oct/2026:12:00:00 +0000", "/other", 200, "GPTBot/1.1"),
      L("1.2.3.7", "10/Oct/2026:12:00:00 +0000", "/project-x/app.js", 200, "GPTBot/1.1"),
      L("9.9.9.9", "10/Oct/2026:12:00:00 +0000", "/project-x/", 200, "Mozilla/5.0 Chrome/131"),
      "garbage line",
    ], "/project-x");
    expect(t.lines).toBe(7);
    expect(t.matched).toBe(3);
    expect([...t.hits.values()].map((h) => [h.bot, h.path, h.status, h.hits])).toEqual([["GPTBot", "/project-x/units", 200, 2], ["PerplexityBot", "/project-x/gone", 404, 1]]);
  });
});

describe("AI engine responses", () => {
  it("OpenAI Responses: text and url citations", () => {
    expect(readOpenAI({ output: [{ type: "web_search_call" }, { type: "message", content: [{ type: "output_text", text: "1. Acme", annotations: [{ type: "url_citation", url: "https://acme.test/a" }, { type: "url_citation", url: "https://acme.test/a" }] }] }] }))
      .toEqual({ text: "1. Acme", sources: ["https://acme.test/a"] });
    expect(readOpenAI({ output_text: "fallback" }).text).toBe("fallback");
  });
  it("Perplexity: citations and search results, markers removed", () => {
    expect(readPerplexity({ choices: [{ message: { content: "Acme is good [1][2]." } }], citations: ["https://a.test"], search_results: [{ url: "https://b.test" }] }))
      .toEqual({ text: "Acme is good .", sources: ["https://a.test", "https://b.test"] });
  });
  it("Gemini: parts joined; grounding sources by domain (redirect links dropped)", () => {
    expect(readGemini({ candidates: [{ content: { parts: [{ text: "1. Acme" }, { text: "\n2. Beta" }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/x", title: "acme.test" } }, { web: { uri: "https://vertexaisearch.cloud.google.com/y", title: "Some page title" } }] } }] }))
      .toEqual({ text: "1. Acme\n2. Beta", sources: ["https://acme.test"] });
    expect(readGemini({}).text).toBe("");
  });
});

describe("per-page AI readiness and share of voice", () => {
  it("scores answer-ready pages higher and says what's missing", () => {
    const thin = analyzeHtml("<html><body><h1>Units</h1><p>Nice.</p></body></html>", "https://a.test/u", { status: 200, ms: 1, bytes: 1 });
    const good = analyzeHtml(`<html><head><title>Units in Nile Heights</title><meta name="description" content="2–4 bed apartments"><meta property="article:modified_time" content="2026-11-01"><script type="application/ld+json">{"@type":"Product","name":"x"}</script></head><body><main><h1>Units</h1><p>Nile Heights offers 2 to 4 bedroom apartments in New Cairo from 3.5M EGP with 8 years of installments.</p>
      <h2>How much is the down payment?</h2><p>10% on signing.</p><h2>When is delivery?</h2><p>Q3 2028.</p><ul><li>120 m²</li></ul><p>${"word ".repeat(400)}</p></main></body></html>`, "https://a.test/g", { status: 200, ms: 1, bytes: 1 });
    const a = pageGeo(thin, new Date("2026-12-01")), b = pageGeo(good, new Date("2026-12-01"));
    expect(b.score).toBeGreaterThan(80);
    expect(a.score).toBeLessThan(30);
    expect(a.missing[0]).toMatch(/direct answer|questions/);
    expect(b.missing).not.toContain("Use exactly one H1 that names the subject");
  });
  it("share of voice from answers", () => {
    const s = shareOfVoice([{ mentioned: true, competitors: "Beta, Gamma" }, { mentioned: false, competitors: "Beta" }, { mentioned: true, competitors: "" }]);
    expect(s).toMatchObject({ answers: 3, brandMentions: 2, mentionRate: 67, share: 40 });
    expect(s.top[0]).toEqual({ name: "beta", mentions: 2, share: 67 });
  });
});
