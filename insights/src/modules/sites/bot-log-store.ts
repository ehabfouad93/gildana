import "server-only";
import { gunzipSync } from "node:zlib";
import { db } from "@/lib/db";
import { newTally, tallyLine } from "@/lib/bot-log";

/**
 * Reads an access log (plain or .gz) from a request body, line by line, and
 * stores the AI-bot hits. Counts for the days in the log replace what was
 * stored for those days, so sending the same log twice doesn't double them.
 */
export async function saveBotLog(site: { id: string; path: string }, req: Request): Promise<{ lines: number; matched: number; days: number }> {
  const t = newTally();
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > 200 * 1024 * 1024) throw new Error("Log too large (max 200 MB) — send one day at a time.");
  const raw = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
  const text = new TextDecoder().decode(raw);
  let i = 0;
  while (i < text.length) {
    const j = text.indexOf("\n", i);
    const end = j < 0 ? text.length : j;
    tallyLine(t, text.slice(i, end).replace(/\r$/, ""), site.path);
    i = end + 1;
  }
  const rows = [...t.hits.values()];
  const days = [...new Set(rows.map((r) => r.day))];
  if (rows.length) {
    await db.$transaction([
      db.aiBotHit.deleteMany({ where: { siteId: site.id, day: { in: days.map((d) => new Date(d)) } } }),
      db.aiBotHit.createMany({ data: rows.map((r) => ({ siteId: site.id, day: new Date(r.day), bot: r.bot, path: r.path, status: r.status, hits: r.hits })) }),
    ]);
  }
  return { lines: t.lines, matched: t.matched, days: days.length };
}
