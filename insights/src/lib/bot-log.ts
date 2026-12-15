import { AI_BOTS } from "@/lib/geo";
import { inScope } from "@/lib/site-origin";

/**
 * AI crawler visits from a web server access log (nginx / Apache "combined"
 * format, the default on most hosts). Bots don't run JavaScript, so the
 * tracking script never sees them — the server log does. Matched by user
 * agent only (not verified by IP), which is how the log reports them.
 */

/** AI assistants and the classic search engines (for comparison). */
export const LOG_BOTS: { agent: string; owner: string; purpose: string }[] = [
  ...AI_BOTS,
  { agent: "Perplexity-User", owner: "Perplexity", purpose: "user-requested browsing" },
  { agent: "meta-externalagent", owner: "Meta", purpose: "Meta AI training / search" },
  { agent: "Amazonbot", owner: "Amazon", purpose: "Alexa / AI" },
  { agent: "Bytespider", owner: "ByteDance", purpose: "training" },
  { agent: "DuckAssistBot", owner: "DuckDuckGo", purpose: "AI answers" },
  { agent: "MistralAI-User", owner: "Mistral", purpose: "user-requested browsing" },
  { agent: "Googlebot", owner: "Google", purpose: "search index" },
  { agent: "bingbot", owner: "Microsoft", purpose: "search index (also feeds Copilot)" },
];
// Longest first so "ChatGPT-User" isn't read as another bot's substring, and "Claude-SearchBot" before "ClaudeBot".
const ORDER = [...LOG_BOTS].sort((a, b) => b.agent.length - a.agent.length);

export const botOf = (ua: string) => ORDER.find((b) => ua.toLowerCase().includes(b.agent.toLowerCase()))?.agent ?? null;

const LINE = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:[A-Z]+) (\S+)[^"]*" (\d{3}) \S+(?: "[^"]*" "([^"]*)")?/;
const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** "10/Oct/2026:13:55:36 +0000" → "2026-10-10" (UTC day). */
export function logDay(t: string): string | null {
  const m = t.match(/^(\d{1,2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/);
  if (!m || MONTHS[m[2]] == null) return null;
  const off = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  const d = Date.UTC(Number(m[3]), MONTHS[m[2]], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6])) - off * 60_000;
  return new Date(d).toISOString().slice(0, 10);
}

export type BotHitKey = { day: string; bot: string; path: string; status: number };

export type Tally = { hits: Map<string, BotHitKey & { hits: number }>; lines: number; matched: number };
export const newTally = (): Tally => ({ hits: new Map(), lines: 0, matched: 0 });

/** Counts one log line if it's a bot request for a page of the site (skips other traffic, assets and paths outside the site's section). */
export function tallyLine(t: Tally, line: string, sitePath = "") {
  t.lines++;
  const m = line.match(LINE);
  if (!m || !m[5]) return;
  const bot = botOf(m[5]);
  if (!bot) return;
  const path = m[3].split("?")[0].slice(0, 300);
  if (/\.(css|js|png|jpe?g|gif|webp|svg|ico|woff2?|map)$/i.test(path) || !inScope(sitePath, path)) return;
  const day = logDay(m[2]);
  if (!day) return;
  const status = Number(m[4]);
  const k = `${day}|${bot}|${path}|${status}`;
  const cur = t.hits.get(k);
  if (cur) cur.hits++;
  else t.hits.set(k, { day, bot, path, status, hits: 1 });
  t.matched++;
}

/** Aggregates bot hits per day, bot, path and status. */
export function parseAccessLog(lines: Iterable<string>, sitePath = ""): Tally {
  const t = newTally();
  for (const line of lines) tallyLine(t, line, sitePath);
  return t;
}
