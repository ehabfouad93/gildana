import Link from "next/link";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { Story } from "@/components/story";
import { short } from "@/components/bits";
import { DataTable } from "@/components/table";
import { byCreative, byElement, fatigue, type Fatigue } from "@/lib/creative-insights";
import { money } from "@/lib/format";
import { pageContext, qs, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { creativeData } from "@/lib/queries";
import { canEdit, canFeature } from "@/lib/tenancy";

export const metadata = { title: "Creatives" };

const VIEWS = { creatives: "Creatives", elements: "Headlines, texts & buttons", fatigue: "Fatigue" } as const;
const TONE: Record<Fatigue["level"], string> = { tired: "bg-red-100 text-bad", watch: "bg-amber-100 text-amber-800", fresh: "bg-green-100 text-good", new: "bg-slate-100 text-slate-600" };
const LABEL: Record<Fatigue["level"], string> = { tired: "Tired", watch: "Watch", fresh: "Fresh", new: "New" };
const ELEMENTS = [["headline", "Headlines"], ["body", "Texts"], ["cta", "Buttons"], ["format", "Formats"]] as const;

/**
 * Creatives across every campaign: the same creative counted together
 * wherever it runs, which elements work, and which ads are tiring.
 */
export default async function Creatives({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "creatives");
  const { scope, range, t } = c;
  const view = (c.one("v") in VIEWS ? c.one("v") : "creatives") as keyof typeof VIEWS;
  const ads = await creativeData(scope, range, { platform: c.platform });
  const cur = scope.currency;
  const m = (n: number | null) => (n == null ? "—" : money(n, cur));

  return (
    <>
      <PageHeader title="Creatives" sub={`${ads.length} ads with delivery · ${range.from} → ${range.to}`}>
        <Link className="btn-ghost" href="/creatives/library">Creative library</Link>
        {canFeature(c.viewer, "creatives.grid") && canEdit(c.viewer) && <Link className="btn" href="/creatives/grid">+ Test new creatives</Link>}
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} />
      </PageHeader>
      <div className="mb-4 flex gap-4 border-b border-line">
        {Object.entries(VIEWS).map(([k, label]) => (
          <Link key={k} href={qs(c.sp, { v: k === "creatives" ? undefined : k })} className={`-mb-px border-b-2 px-1 pb-2 text-sm ${k === view ? "border-accent font-semibold" : "border-transparent text-muted hover:text-ink"}`}>{label}</Link>
        ))}
      </div>

      {view === "creatives" && (() => {
        const all = byCreative(ads);
        const tot = all.reduce((x, r) => ({ spend: x.spend + r.spend, results: x.results + r.results }), { spend: 0, results: 0 });
        const avg = tot.results ? tot.spend / tot.results : null;
        const unit = "result";
        const best = all.filter((r) => r.results >= 5 && r.cpr != null && avg != null && r.cpr <= avg).sort((x, y) => y.results - x.results)[0];
        const status = (r: (typeof all)[number]): [string, string] => {
          if (r.fatigue.level === "tired") return ["Tired", "bg-[#FDF2DC] text-[#9A6A0C]"];
          if (r === best) return ["Best", "bg-[#E3F7EC] text-good"];
          if (r.results < 5 || r.cpr == null || avg == null) return ["Learning", "bg-[#E4F1FC] text-[#1F6FB0]"];
          if (r.cpr >= avg * 1.5) return ["Costly", "bg-[#FDECE8] text-[#B4432F]"];
          if (r.cpr <= avg * 0.85) return [r.fatigue.level === "fresh" ? "Rising" : "Good", "bg-[#E3F7EC] text-good"];
          return ["Steady", "bg-[#EEF1EE] text-[#55625B]"];
        };
        const fmtName = (raw: string) => {
          const f = (raw || "").toLowerCase();
          if (/video|spark|ctv|reel|story/.test(f)) return "Video";
          if (/carousel|collection|document/.test(f)) return "Carousel";
          if (/search|text|responsive/.test(f)) return "Text";
          if (/image|display|native|snap|banner|lead/.test(f)) return "Image";
          return "Other";
        };
        const formats = [...new Set(all.map((r) => fmtName(r.sample.format)))].map((f) => [f, all.filter((r) => fmtName(r.sample.format) === f).length] as const).sort((x, y) => y[1] - x[1]);
        const tired = all.filter((r) => r.fatigue.level === "tired");
        const f = c.one("f");
        const rows = f === "tired" ? tired : f ? all.filter((r) => fmtName(r.sample.format) === f) : all;
        const n = Math.max(24, Number(c.one("n")) || 24);

        // What's working: the cheapest format against the dearest, the best creative, how many are tired.
        const byFormat = formats.map(([name]) => {
          const g = all.filter((r) => fmtName(r.sample.format) === name), sp = g.reduce((x, r) => x + r.spend, 0), rs = g.reduce((x, r) => x + r.results, 0);
          return { value: name, results: rs, cpr: rs ? sp / rs : null };
        }).filter((x) => x.results >= 10 && x.cpr != null).sort((x, y) => x.cpr! - y.cpr!);
        const fGap = byFormat.length > 1 ? 1 - byFormat[0].cpr! / byFormat[byFormat.length - 1].cpr! : 0;
        const heads = byElement(ads, "headline").filter((x) => x.impressions >= 2000 && x.ctr != null).sort((x, y) => y.ctr! - x.ctr!);
        const lines: { tone: "good" | "bad" | "info"; text: React.ReactNode }[] = [];
        if (best) lines.push({ tone: "good", text: <>&ldquo;{best.sample.headline || best.sample.name}&rdquo; is your best ad: {Math.round(best.results).toLocaleString("en-US")} results at {m(best.cpr)} each.</> });
        if (tired.length) lines.push({ tone: "info", text: `${tired.length} ${tired.length === 1 ? "ad is" : "ads are"} tired: clicks are falling while cost or frequency rises.` });
        if (heads.length > 2 && heads[heads.length - 1].ctr! < heads[0].ctr! * 0.6) lines.push({ tone: "bad", text: <>&ldquo;{heads[heads.length - 1].value.slice(0, 60)}&rdquo; gets {Math.round((heads[heads.length - 1].ctr! / heads[0].ctr!) * 100)}% of the clicks of your best headline.</> });
        const title = fGap >= 0.15
          ? <><em>{byFormat[0].value}</em> ads bring results for {Math.round(fGap * 100)}% less than {byFormat[byFormat.length - 1].value.toLowerCase()} ads.</>
          : best ? <>Your best creative brings {unit}s at <em>{m(best.cpr)}</em> each.</> : <>Here is how every creative is <em>doing</em>.</>;

        const words = (["headline", "body", "cta"] as const).flatMap((k) => byElement(ads, k).filter((x) => x.ads >= 2 && x.impressions >= 1000).slice(0, 3).map((x) => ({ ...x, kind: k })));
        const wordTag = (x: (typeof words)[number]): [string, string] => {
          if (x.cpr == null || avg == null) return ["Learning", "bg-[#E4F1FC] text-[#1F6FB0]"];
          if (x.cpr <= avg * 0.8) return [x.kind === "headline" ? "Best headline" : x.kind === "body" ? "Best text" : "Best button", "bg-[#E3F7EC] text-good"];
          if (x.cpr <= avg) return ["Good", "bg-[#EEF1EE] text-[#55625B]"];
          if (x.cpr >= avg * 1.5) return ["Drop it", "bg-[#FDECE8] text-[#B4432F]"];
          return ["Weaker", "bg-[#FDF2DC] text-[#9A6A0C]"];
        };
        const KIND = { headline: "Headline", body: "Primary text", cta: "Button" };
        const GRAD = ["linear-gradient(160deg,#0B2A1F,#12704A)", "linear-gradient(160deg,#10201A,#0E9384)", "linear-gradient(160deg,#1F3B5A,#3B9EEB)", "linear-gradient(160deg,#3A2A0A,#C98A1B)"];

        return (
          <>
            {all.length > 0 && (
              <div className="mb-4">
                <Story kick="What's working" title={title} lines={lines}
                  actions={<>
                    {tired.length > 0 && <Link href={qs(c.sp, { f: "tired", n: undefined })} className="btn !bg-brand !text-forest">See the {tired.length} tired {tired.length === 1 ? "ad" : "ads"}</Link>}
                    {best && <Link href={`/campaigns/${best.sample.campaignId}?tab=ads`} className="btn-ghost">Open the best ad</Link>}
                  </>} />
              </div>
            )}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[15px]">A creative used in several ad sets or campaigns is one card, with its results added up.</p>
              <div className="seg flex-wrap">
                <Link href={qs(c.sp, { f: undefined, n: undefined })} className={!f ? "on" : ""}>All {all.length}</Link>
                {tired.length > 0 && <Link href={qs(c.sp, { f: "tired", n: undefined })} className={f === "tired" ? "on" : ""}>Tired {tired.length}</Link>}
                {formats.length > 1 && formats.map(([name, k]) => <Link key={name} href={qs(c.sp, { f: name, n: undefined })} className={f === name ? "on" : ""}>{name} {k}</Link>)}
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {rows.slice(0, n).map((r, i) => {
                const [st, tone] = status(r);
                const freq = r.reach > 0 ? r.impressions / r.reach : null;
                const plat = PLATFORM_META[r.sample.platform as keyof typeof PLATFORM_META];
                return (
                  <div key={r.key} className="card flex flex-col overflow-hidden !p-0">
                    <Link href={`/campaigns/${r.sample.campaignId}?tab=ads`} className="relative block h-44 overflow-hidden" style={{ background: r.sample.thumbUrl ? "#EEF1EC" : GRAD[i % GRAD.length] }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {r.sample.thumbUrl ? <img src={r.sample.thumbUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                        : <span className="serif absolute inset-x-4 bottom-4 line-clamp-3 text-[24px] leading-[1.05] text-white">{r.sample.headline || r.sample.name}</span>}
                      <span className="absolute start-2.5 top-2.5 rounded-md bg-forest/70 px-2 py-0.5 text-[11px] font-semibold text-white">{fmtName(r.sample.format)}</span>
                      <span className="absolute end-2.5 top-2.5 flex items-center gap-1 rounded-md bg-white/90 px-2 py-0.5 text-[11px] font-semibold"><i className="h-1.5 w-1.5 rounded-full" style={{ background: plat.color }} />{plat.label}</span>
                    </Link>
                    <div className="flex flex-1 flex-col gap-2.5 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <b className="line-clamp-1 text-[15px]" title={r.sample.headline || r.sample.name}>{r.sample.headline || r.sample.name}</b>
                          <small className="block truncate text-[12.5px] text-muted">{r.adSets} ad set{r.adSets > 1 ? "s" : ""} · {r.campaigns} campaign{r.campaigns > 1 ? "s" : ""}{r.campaigns === 1 ? ` · ${r.sample.campaignName}` : ""}</small>
                        </div>
                        <span className={`pill shrink-0 ${tone}`} title={r.fatigue.note}>{st}</span>
                      </div>
                      <div className="grid grid-cols-3 gap-1 text-[11.5px] text-muted">
                        <div>Results<b className="block text-[15px] text-ink tabular-nums">{Math.round(r.results).toLocaleString("en-US")}</b></div>
                        <div>Cost each<b className="block text-[15px] text-ink tabular-nums">{r.cpr == null ? "—" : Math.round(r.cpr).toLocaleString("en-US")}</b></div>
                        <div>CTR<b className="block text-[15px] text-ink tabular-nums">{r.ctr != null ? `${r.ctr.toFixed(2)}%` : "—"}</b></div>
                      </div>
                      <div className="mt-auto flex items-center gap-2 text-[12px] text-muted">
                        <span className="whitespace-nowrap">{freq ? `Seen ${freq.toFixed(1)}× each · ${short(r.reach)}` : `${short(r.impressions)} views`}</span>
                        {freq && <span className="block h-1.5 flex-1 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${Math.min(100, (freq / 5) * 100)}%`, background: freq < 2.5 ? "#12B76A" : freq < 3.5 ? "#F3B547" : "#F0705A" }} /></span>}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            {!rows.length && <div className="card text-sm text-muted">No ads with delivery in this view.</div>}
            {rows.length > n && <div className="mt-4 text-center"><Link scroll={false} href={qs(c.sp, { n: String(n + 24) })} className="btn-ghost">Show more · {rows.length - n} left</Link></div>}

            {words.length > 0 && (
              <div className="card mt-5 !px-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><h3 className="text-[15px] font-semibold">Headlines, texts &amp; buttons</h3><p className="text-[13px] text-muted">The same words across different ads, compared fairly.</p></div>
                  <Link href={qs(c.sp, { v: "elements" })} className="text-[13px] text-accent hover:underline">All words →</Link>
                </div>
                <div className="mt-2 overflow-x-auto">
                  <table className="tbl min-w-[640px]">
                    <thead><tr><th>Words</th><th className="num">Used in</th><th className="num">CTR</th><th className="num">Cost each</th><th /></tr></thead>
                    <tbody>
                      {words.map((x) => {
                        const [tag, tone] = wordTag(x);
                        return (
                          <tr key={x.kind + x.value}>
                            <td className="!whitespace-normal"><b className="line-clamp-1">{x.value}</b><small className="text-xs text-muted">{KIND[x.kind]}</small></td>
                            <td className="num">{x.ads} ads</td>
                            <td className="num font-semibold">{x.ctr == null ? "—" : `${x.ctr.toFixed(2)}%`}</td>
                            <td className="num">{x.cpr == null ? "—" : Math.round(x.cpr).toLocaleString("en-US")}</td>
                            <td><span className={`pill ${tone}`}>{tag}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        );
      })()}

      {view === "elements" && (
        <div className="grid gap-4 lg:grid-cols-2">
          {ELEMENTS.map(([field, title]) => (
            <div key={field} className="card">
              <h2 className="mb-2 text-sm font-semibold">{title}</h2>
              <DataTable search={field === "headline" || field === "body"} currency={cur} initialSort="spend" csvName={`creative-${field}`} limit={25}
                cols={[{ key: "value", label: title.replace(/s$/, ""), wrap: true }, { key: "ads", label: "Ads", fmt: "num" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "results", label: "Results", fmt: "num" }, { key: "cpr", label: "Cost each", fmt: "money2" }, { key: "ctr", label: "CTR", fmt: "pct" }]}
                rows={byElement(ads, field).map((x) => ({ value: x.value.slice(0, 220), ads: x.ads, spend: x.spend, results: x.results, cpr: x.cpr, ctr: x.ctr }))} />
            </div>
          ))}
        </div>
      )}

      {view === "fatigue" && (() => {
        const rows = ads.filter((a) => a.status === "ACTIVE").map((a) => ({ a, f: fatigue(a.days) })).filter((x) => x.f.level === "tired" || x.f.level === "watch")
          .sort((x, y) => (x.f.level === y.f.level ? y.a.spend - x.a.spend : x.f.level === "tired" ? -1 : 1));
        return (
          <div className="card">
            <p className="mb-3 text-xs text-muted">Active ads whose click rate is falling while their cost per result or frequency rises — each ad&apos;s last 7 delivery days against its own first 7. Tired ads are also suggested for a pause in To-do.</p>
            <div className="overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>Ad</th><th>State</th><th className="num">Click rate</th><th className="num">Cost per result</th><th className="num">Frequency</th><th className="num">Spend</th><th /></tr></thead>
                <tbody>
                  {rows.map(({ a, f }) => {
                    const ch = (x: number | null, bad: (v: number) => boolean) => (x == null ? <span className="text-muted">—</span> : <span className={bad(x) ? "text-bad" : ""}>{x > 0 ? "+" : ""}{Math.round(x * 100)}%</span>);
                    return (
                      <tr key={a.id}>
                        <td className="!whitespace-normal"><div className="font-medium">{a.name}</div><div className="text-xs text-muted">{a.campaignName} › {a.adSetName}</div></td>
                        <td><span className={`pill ${TONE[f.level]}`}>{LABEL[f.level]}</span></td>
                        <td className="num">{ch(f.ctrChange, (v) => v <= -0.15)}</td>
                        <td className="num">{ch(f.costChange, (v) => v >= 0.2)}</td>
                        <td className="num">{ch(f.freqChange, (v) => v >= 0.3)}</td>
                        <td className="num">{money(a.spend, cur, 0)}</td>
                        <td><Link className="text-xs text-accent hover:underline" href={`/campaigns/${a.campaignId}?tab=ads`}>Open campaign →</Link></td>
                      </tr>
                    );
                  })}
                  {!rows.length && <tr><td colSpan={7} className="text-muted">No active ad looks tired in this view.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </>
  );
}
