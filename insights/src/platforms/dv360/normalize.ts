import type { RemoteStat } from "../types";

/** Display & Video 360 → Insights shapes. Pure, unit-tested. */

export const statusOf = (s?: string) => (s === "ENTITY_STATUS_ACTIVE" ? "ACTIVE" : s === "ENTITY_STATUS_PAUSED" ? "PAUSED" : s === "ENTITY_STATUS_ARCHIVED" ? "ARCHIVED" : s === "ENTITY_STATUS_DRAFT" ? "DRAFT" : (s ?? "").replace(/^ENTITY_STATUS_/, ""));
export const toStatus = (s: "ACTIVE" | "PAUSED") => (s === "ACTIVE" ? "ENTITY_STATUS_ACTIVE" : "ENTITY_STATUS_PAUSED");
export const micros = (v: unknown) => Number(v ?? 0) / 1_000_000;
export const toMicros = (n: number) => String(Math.round(n * 1_000_000));

type GDate = { year?: number; month?: number; day?: number } | undefined;
export const dateOf = (d: GDate) => (d?.year ? `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}` : undefined);
export const gDate = (ymd: string) => { const [year, month, day] = ymd.split("-").map(Number); return { year, month, day }; };

/** Ad = one creative in one line item (DV360 assigns creatives to line items). */
export const adId = (lineItemId: string, creativeId: string) => `${lineItemId}:${creativeId}`;

// ───────── Bid Manager report (CSV) ─────────

export type ReportRow = { date: string; campaignId: string; lineItemId: string; creativeId: string; impressions: number; clicks: number; conversions: number; spend: number; videoViews: number };

function csvLine(line: string): string[] {
  const out: string[] = [];
  let cell = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cell); cell = ""; }
    else cell += ch;
  }
  out.push(cell);
  return out;
}

const num = (s: string | undefined) => { const n = Number(String(s ?? "").replace(/[^\d.-]/g, "")); return Number.isFinite(n) ? n : 0; };

/**
 * Parses a DV360 standard report. Columns are found by name (Bid Manager adds
 * the currency to cost headers); the summary lines at the end are skipped.
 */
export function parseReport(csv: string): ReportRow[] {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const head = csvLine(lines[0] ?? "").map((h) => h.trim().toLowerCase());
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const c = {
    date: col(/^date$/), campaign: col(/^campaign id$/), line: col(/^line item id$/), creative: col(/^creative id$/),
    imp: col(/^impressions$/), clicks: col(/^clicks$/), conv: col(/^total conversions$/), cost: col(/media cost/), video: col(/complete views|completions/),
  };
  if (c.date < 0 || c.imp < 0) throw new Error("Unexpected DV360 report columns: " + head.slice(0, 12).join(", "));
  const out: ReportRow[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) break; // the summary block starts after an empty line
    const r = csvLine(line);
    const d = (r[c.date] ?? "").trim().replace(/\//g, "-");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    out.push({
      date: d, campaignId: (r[c.campaign] ?? "").trim(), lineItemId: (r[c.line] ?? "").trim(), creativeId: c.creative >= 0 ? (r[c.creative] ?? "").trim() : "",
      impressions: num(r[c.imp]), clicks: num(r[c.clicks]), conversions: num(r[c.conv]), spend: num(r[c.cost]), videoViews: c.video >= 0 ? num(r[c.video]) : 0,
    });
  }
  return out;
}

/** Daily stats at ad (line item × creative), ad set (line item), campaign and account level. */
export function rollup(rows: ReportRow[], accountId: string): RemoteStat[] {
  const acc = new Map<string, RemoteStat>();
  const add = (level: RemoteStat["level"], externalId: string, r: ReportRow) => {
    if (!externalId) return;
    const k = `${level}|${externalId}|${r.date}`;
    const s = acc.get(k) ?? { level, externalId, date: r.date, spend: 0, impressions: 0, clicks: 0, conversions: 0, videoViews: 0 };
    s.spend! += r.spend; s.impressions! += r.impressions; s.clicks! += r.clicks; s.conversions! += r.conversions; s.videoViews! += r.videoViews;
    acc.set(k, s);
  };
  for (const r of rows) {
    if (r.creativeId) add("AD", adId(r.lineItemId, r.creativeId), r);
    add("ADSET", r.lineItemId, r);
    add("CAMPAIGN", r.campaignId, r);
    add("ACCOUNT", accountId, r);
  }
  return [...acc.values()].map((s) => ({ ...s, spend: Math.round(s.spend! * 100) / 100 }));
}
