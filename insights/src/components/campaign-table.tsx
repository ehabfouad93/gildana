"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { addTagToCampaignsAction } from "@/app/actions/tags";
import type { Verdict } from "@/lib/campaign-verdict";

export type CampaignRow = {
  id: string; name: string; href: string; platform: string; color: string; sub: string;
  tags: { id: string; name: string; color: string }[];
  status: string; group: "active" | "learning" | "review" | "paused"; objective: string; currency: string;
  spend: number; share: number; impressions: number; clicks: number; ctr: number | null;
  results: number; cost: number | null; costRatio: number | null; roas: number | null; weeks: number[]; verdict: Verdict;
};

const TABS = [["all", "All"], ["active", "Active"], ["learning", "Learning"], ["review", "Needs review"], ["paused", "Paused"]] as const;
const GROUP_PILL: Record<CampaignRow["group"], [string, string, string]> = {
  active: ["Active", "#E3F7EC", "#0E8A50"], learning: ["Learning", "#E4F1FC", "#1F6FB0"], review: ["Review", "#FDF2DC", "#9A6A0C"], paused: ["Paused", "#EEF1EE", "#55625B"],
};
const VERDICT: Record<Verdict, [string, string, string, string]> = {
  scale: ["Scale", "↑", "#E3F7EC", "#0E8A50"], keep: ["Keep", "→", "#EEF1EE", "#3B4842"], watch: ["Watch", "◷", "#FDF2DC", "#9A6A0C"],
  fix: ["Fix", "!", "#FDECE8", "#B4432F"], learning: ["Learning", "·", "#E4F1FC", "#1F6FB0"],
};
const PAGE = 25;

const short = (n: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: n >= 1e6 ? 1 : n >= 1e3 ? 1 : 0 }).format(n);
const int = (n: number) => Math.round(n).toLocaleString("en-US");
const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 });

function Spark({ v, color }: { v: number[]; color: string }) {
  if (v.length < 2 || v.every((x) => x === 0)) return <span className="text-xs text-muted">—</span>;
  const max = Math.max(...v), min = Math.min(...v), span = max - min || 1;
  const d = v.map((x, i) => `${i ? "L" : "M"}${((i / (v.length - 1)) * 92).toFixed(1)} ${(22 - ((x - min) / span) * 18).toFixed(1)}`).join(" ");
  return <svg width="92" height="26" viewBox="0 0 92 26" aria-hidden="true"><path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

/** Cost per result with a small gauge: the dark tick is the average; green under it, amber a bit over, red well over. */
function CostBar({ cost, ratio }: { cost: number | null; ratio: number | null }) {
  if (cost == null) return <span className="text-muted">—</span>;
  const color = ratio == null ? "#B8C4BD" : ratio <= 1 ? "#12B76A" : ratio < 1.25 ? "#F3B547" : "#F0705A";
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="tabular-nums">{money(cost)}</span>
      {ratio != null && (
        <span className="relative block h-1.5 w-[92px] rounded-full bg-[#EEF1EC]">
          <i className="absolute inset-y-0 start-0 block rounded-full" style={{ width: `${Math.min(100, ratio * 50)}%`, background: color }} />
          <i className="absolute -top-[3px] block h-3 w-3 -translate-x-1/2 rounded-[3px] bg-forest" style={{ left: "50%" }} />
        </span>
      )}
    </span>
  );
}

type SortKey = "name" | "spend" | "impressions" | "clicks" | "ctr" | "results" | "cost" | "roas";

export function CampaignTable({ rows, resultLabel, costLabel, tags, canTag }: {
  rows: CampaignRow[]; resultLabel: string; costLabel: string;
  tags: { id: string; name: string; color: string }[]; canTag: boolean;
}) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("all");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "spend", dir: -1 });
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [tagId, setTagId] = useState("");
  const [msg, setMsg] = useState("");
  const [pending, start] = useTransition();

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows.length };
    for (const r of rows) c[r.group] = (c[r.group] ?? 0) + 1;
    return c;
  }, [rows]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => (tab === "all" || r.group === tab) && (!needle || `${r.name} ${r.sub} ${r.tags.map((t) => t.name).join(" ")}`.toLowerCase().includes(needle)));
    const val = (r: CampaignRow) => (sort.k === "name" ? r.name.toLowerCase() : (r[sort.k] as number | null) ?? -Infinity);
    return list.sort((a, b) => { const x = val(a), y = val(b); return x < y ? -sort.dir : x > y ? sort.dir : 0; });
  }, [rows, tab, q, sort]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const slice = shown.slice(cur * PAGE, cur * PAGE + PAGE);
  const ids = [...picked];
  const names = rows.filter((r) => picked.has(r.id)).map((r) => r.name);

  const th = (k: SortKey, label: string, right = true) => (
    <th className={`cursor-pointer select-none whitespace-nowrap ${right ? "num" : ""}`} onClick={() => setSort((s) => ({ k, dir: s.k === k ? (s.dir === 1 ? -1 : 1) : -1 }))}>
      {label}{sort.k === k ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
    </th>
  );
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = slice.length > 0 && slice.every((r) => picked.has(r.id));

  return (
    <div className="relative rounded-2xl border border-line bg-panel">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <div className="flex flex-wrap gap-1">
          {TABS.map(([k, l]) => (counts[k] || k === "all") ? (
            <button key={k} type="button" onClick={() => { setTab(k); setPage(0); }}
              className={`inline-flex items-center gap-2 rounded-[10px] px-3 py-1.5 text-[14px] ${tab === k ? "bg-forest font-semibold text-white" : "text-[#3B4842] hover:bg-bg"}`}>
              {l}<span className={`rounded-full px-1.5 text-[11px] font-semibold ${tab === k ? "bg-white/15" : k === "review" ? "bg-[#FDECE8] text-[#B4432F]" : "bg-bg text-muted"}`}>{counts[k] ?? 0}</span>
            </button>
          ) : null)}
        </div>
        <input value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder="⌕  Find a campaign" className="ms-auto w-56 rounded-full border border-line bg-panel px-3.5 py-[7px] text-[13px] outline-none focus:border-brand" />
      </div>
      <div className="overflow-x-auto">
        <table className="tbl min-w-[1080px]">
          <thead>
            <tr>
              <th className="!w-10"><input type="checkbox" aria-label="Select page" checked={allOn} onChange={() => setPicked((p) => { const n = new Set(p); for (const r of slice) { if (allOn) n.delete(r.id); else n.add(r.id); } return n; })} /></th>
              {th("name", "Campaign", false)}
              <th>Status</th>
              {th("spend", "Spend")}{th("impressions", "Impr.")}{th("clicks", "Clicks")}{th("ctr", "CTR")}{th("results", resultLabel)}{th("cost", costLabel)}{th("roas", "ROAS")}
              <th>8 weeks</th><th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {slice.map((r) => {
              const g = GROUP_PILL[r.group], v = VERDICT[r.verdict];
              return (
                <tr key={r.id} className={picked.has(r.id) ? "!bg-[#F3FAF5]" : ""}>
                  <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={picked.has(r.id)} onChange={() => toggle(r.id)} /></td>
                  <td className="min-w-64 max-w-[340px]">
                    <Link href={r.href} className="block font-semibold hover:underline">{r.name}</Link>
                    <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted"><i className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color }} /><span className="truncate">{r.sub}</span></span>
                    {r.tags.length > 0 && <span className="mt-1 flex flex-wrap gap-1">{r.tags.map((t) => <span key={t.id} className="rounded-md px-1.5 text-[11px] font-semibold" style={{ background: `${t.color}22`, color: t.color }}>{t.name}</span>)}</span>}
                  </td>
                  <td><span className="rounded-full px-2 py-0.5 text-[11.5px] font-semibold" style={{ background: g[1], color: g[2] }}>{g[0]}</span>{r.objective && <small className="mt-1 block text-xs text-muted">{r.objective}</small>}</td>
                  <td className="num">
                    <b className="tabular-nums">{short(r.spend)}</b>{r.currency && <small className="ms-1 text-[10.5px] text-muted">{r.currency}</small>}
                    <span className="ms-auto mt-1 block h-1.5 w-[86px] overflow-hidden rounded-full bg-[#EEF1EC] [margin-inline-start:auto]"><i className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(2, Math.min(100, r.share * 100 * 2))}%` }} /></span>
                    <small className="block text-[11.5px] text-muted">{(r.share * 100).toFixed(r.share < 0.1 ? 1 : 0)}% of spend</small>
                  </td>
                  <td className="num">{short(r.impressions)}</td>
                  <td className="num">{short(r.clicks)}</td>
                  <td className="num">{r.ctr == null ? "—" : `${r.ctr.toFixed(2)}%`}</td>
                  <td className="num font-semibold">{int(r.results)}</td>
                  <td className="num"><CostBar cost={r.cost} ratio={r.costRatio} /></td>
                  <td className="num font-semibold">{r.roas == null ? "—" : `${r.roas.toFixed(1)}×`}</td>
                  <td><Spark v={r.weeks} color={r.verdict === "fix" || r.verdict === "watch" ? "#0E8A50" : r.color} /></td>
                  <td><span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold" style={{ background: v[2], color: v[3] }}><b>{v[1]}</b>{v[0]}</span></td>
                </tr>
              );
            })}
            {!slice.length && <tr><td colSpan={12} className="py-10 text-center text-sm text-muted">No campaigns match.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between px-4 py-3 text-[13px] text-muted">
        <span>Showing {slice.length} of {shown.length}</span>
        {pages > 1 && (
          <span className="flex gap-1">
            {Array.from({ length: pages }, (_, i) => i).filter((i) => i < 3 || i === pages - 1 || Math.abs(i - cur) <= 1).map((i, k, arr) => (
              <span key={i} className="flex gap-1">
                {k > 0 && i - arr[k - 1] > 1 && <span className="px-1">…</span>}
                <button type="button" onClick={() => setPage(i)} className={`h-7 min-w-7 rounded-lg px-2 ${i === cur ? "bg-forest font-semibold text-white" : "hover:bg-bg"}`}>{i + 1}</button>
              </span>
            ))}
          </span>
        )}
      </div>

      {picked.size > 0 && (
        <div className="sticky bottom-4 z-20 mx-auto mb-4 flex w-fit max-w-[95%] flex-wrap items-center gap-2 rounded-2xl bg-forest px-3 py-2 text-[13px] text-white shadow-[0_18px_40px_-16px_rgba(11,42,31,.6)]">
          <b className="px-1.5">{picked.size} selected</b>
          {canTag && tags.length > 0 && (
            <span className="flex items-center gap-1 rounded-lg border border-white/15 px-1.5 py-0.5">
              <select value={tagId} onChange={(e) => setTagId(e.target.value)} className="bg-transparent py-1 text-white outline-none [&>option]:text-ink" aria-label="Tag">
                <option value="">🏷 Add tag…</option>
                {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {tagId && <button type="button" disabled={pending} className="rounded-md bg-white/10 px-2 py-0.5" onClick={() => start(async () => { const r = await addTagToCampaignsAction(tagId, ids); setMsg(r.message); setTagId(""); })}>{pending ? "…" : "Add"}</button>}
            </span>
          )}
          <Link href={`/performance?camp=${ids.slice(0, 50).join(",")}`} className="rounded-lg border border-white/15 px-3 py-1 hover:bg-white/10">Compare</Link>
          <Link href={`/ask?q=${encodeURIComponent(`Compare these campaigns and tell me what to change: ${names.slice(0, 12).join("; ")}`)}`} className="rounded-lg bg-lime px-3 py-1 font-semibold text-forest">✦ Ask AI about these</Link>
          {msg && <span className="text-xs text-lime">{msg}</span>}
          <button type="button" aria-label="Clear selection" className="px-2 text-white/70 hover:text-white" onClick={() => { setPicked(new Set()); setMsg(""); }}>×</button>
        </div>
      )}
    </div>
  );
}
