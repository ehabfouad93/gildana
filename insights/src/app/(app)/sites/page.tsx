import Link from "next/link";
import { siteLabel } from "@/lib/site-origin";
import { createSiteAction } from "@/app/actions/sites";
import { PageHeader } from "@/components/shell";
import { Story } from "@/components/story";
import { Spark, short } from "@/components/bits";
import { db } from "@/lib/db";
import { canEdit, companyIdWhere, companyWhere, requireModule } from "@/lib/tenancy";

export const metadata = { title: "Websites" };

const SPARK = ["#12B76A", "#0E9384", "#3B9EEB", "#2ED3B7", "#8ACB1F", "#F3B547"];

export default async function Sites() {
  const v = await requireModule("sites");
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [companies, sites] = await Promise.all([
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" } }),
    db.site.findMany({
      where: { company: { clientId: v.clientId }, ...companyIdWhere(v) },
      include: { company: true, _count: { select: { goals: true } } },
      orderBy: { name: "asc" },
    }),
  ]);
  const ids = sites.map((s) => s.id);

  // Everything per site in a few grouped queries: sessions, conversions, recordings, a daily line, channels.
  const [byDay, channels, seo, mentions] = ids.length ? await Promise.all([
    db.$queryRaw<{ siteId: string; d: Date; n: bigint; conv: bigint; rec: bigint }[]>`
      SELECT "siteId", date_trunc('day', "startedAt") AS d, count(*) AS n,
             count(*) FILTER (WHERE converted) AS conv, count(*) FILTER (WHERE "hasReplay") AS rec
      FROM "TrackSession" WHERE "siteId" = ANY(${ids}) AND "startedAt" >= ${since}
      GROUP BY 1, 2 ORDER BY 2`,
    db.$queryRaw<{ channel: string; n: bigint; conv: bigint }[]>`
      SELECT channel, count(*) AS n, count(*) FILTER (WHERE converted) AS conv
      FROM "TrackSession" WHERE "siteId" = ANY(${ids}) AND "startedAt" >= ${since} GROUP BY 1`,
    db.seoCrawl.findMany({ where: { siteId: { in: ids }, competitor: "", status: "done" }, orderBy: { createdAt: "desc" }, distinct: ["siteId"], select: { siteId: true, score: true } }),
    db.aiVisibility.groupBy({ by: ["promptId", "mentioned"], where: { prompt: { siteId: { in: ids } }, checkedAt: { gte: since } }, _count: true }),
  ]) : [[], [], [], []];
  const prompts = mentions.length ? await db.aiPrompt.findMany({ where: { id: { in: [...new Set(mentions.map((m) => m.promptId))] } }, select: { id: true, siteId: true } }) : [];
  const promptSite = new Map(prompts.map((p) => [p.id, p.siteId]));

  const days = Array.from({ length: 30 }, (_, i) => new Date(since.getTime() + (i + 1) * 86_400_000).toISOString().slice(0, 10));
  const stats = new Map(sites.map((s) => [s.id, { n: 0, conv: 0, rec: 0, line: new Map<string, number>(), named: 0, asked: 0 }]));
  for (const r of byDay) {
    const x = stats.get(r.siteId)!;
    x.n += Number(r.n); x.conv += Number(r.conv); x.rec += Number(r.rec);
    x.line.set(r.d.toISOString().slice(0, 10), Number(r.n));
  }
  for (const m of mentions) {
    const x = stats.get(promptSite.get(m.promptId) ?? "");
    if (!x) continue;
    x.asked += m._count; if (m.mentioned) x.named += m._count;
  }
  const seoBy = new Map(seo.map((s) => [s.siteId, s.score]));

  // The plain-words reading across all sites. Each line only appears when the numbers back it.
  const total = [...stats.values()].reduce((a, x) => ({ n: a.n + x.n, conv: a.conv + x.conv }), { n: 0, conv: 0 });
  const rate = (c: number, n: number) => (n ? (c / n) * 100 : 0);
  const ch = channels.map((c) => ({ name: c.channel, n: Number(c.n), conv: Number(c.conv) })).filter((c) => c.n >= 50);
  const bestCh = ch.map((c) => {
    const restN = total.n - c.n, restC = total.conv - c.conv;
    return { ...c, ratio: restN && restC ? (c.conv / c.n) / (restC / restN) : 0 };
  }).sort((a, b) => b.ratio - a.ratio)[0];
  const lines: { tone: "good" | "bad" | "info"; text: React.ReactNode }[] = [];
  if (total.n) lines.push({ tone: "good", text: `${short(total.n)} sessions in the last 30 days, ${rate(total.conv, total.n).toFixed(1)}% reached a goal.` });
  const ranked = sites.filter((s) => stats.get(s.id)!.n >= 100).sort((a, b) => rate(stats.get(a.id)!.conv, stats.get(a.id)!.n) - rate(stats.get(b.id)!.conv, stats.get(b.id)!.n));
  if (ranked.length > 1) { const s = ranked[0], x = stats.get(s.id)!; lines.push({ tone: "info", text: `${s.name} converts the least, at ${rate(x.conv, x.n).toFixed(1)}%.` }); }
  const unnamed = sites.map((s) => ({ s, x: stats.get(s.id)! })).filter(({ x }) => x.asked >= 3 && x.named / x.asked < 0.4).sort((a, b) => a.x.named / a.x.asked - b.x.named / b.x.asked)[0];
  if (unnamed) lines.push({ tone: "bad", text: `AI assistants name ${unnamed.s.name} in only ${Math.round((unnamed.x.named / unnamed.x.asked) * 100)}% of the answers we checked.` });
  const title = bestCh && bestCh.ratio >= 1.3
    ? <>Visitors from <em>{bestCh.name}</em> convert {bestCh.ratio >= 1.9 ? "twice as often" : `${bestCh.ratio.toFixed(1)}× as often`} as everyone else.</>
    : total.n ? <>Your sites had <em>{short(total.n)} visits</em> this month.</> : <>Add your site and <em>we start counting</em>.</>;

  const tone = (x: number | null | undefined, good: number, ok: number) => x == null ? "text-muted" : x >= good ? "text-good" : x >= ok ? "text-[#9A6A0C]" : "text-[#B4432F]";
  const edit = canEdit(v);

  return (
    <>
      <PageHeader title="Websites" sub="Analytics, heatmaps, session recordings, SEO and AI-search (GEO) audits for each company's site">
        {edit && <a href="#add" className="btn">+ Add website</a>}
      </PageHeader>

      {sites.length > 0 && <div className="mb-4"><Story kick={`Across your ${sites.length} ${sites.length === 1 ? "site" : "sites"}`} title={title} lines={lines} /></div>}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {sites.map((s, i) => {
          const x = stats.get(s.id)!, score = seoBy.get(s.id), ai = x.asked ? Math.round((x.named / x.asked) * 100) : null;
          const live = x.line.has(days[days.length - 1]) || x.line.has(days[days.length - 2]);
          const cell = "rounded-xl bg-bg px-3 py-2.5";
          return (
            <div key={s.id} className="card flex flex-col gap-3.5 !p-5">
              <div className="flex items-start gap-3">
                <span className="serif grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[10px] bg-forest text-[22px] text-lime">{s.name.slice(0, 1).toUpperCase()}</span>
                <Link href={`/sites/${s.id}/analytics`} className="min-w-0 flex-1 hover:underline">
                  <b className="block truncate text-[16px]">{s.name}</b>
                  <small className="block truncate text-[13px] text-muted">{siteLabel(s)}</small>
                </Link>
                {s.isDemo ? <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">demo</span>
                  : live ? <span className="pill bg-[#E3F7EC] text-good">● Live</span>
                  : <Link href={`/sites/${s.id}`} className="pill bg-[#EEF1EE] text-[#55625B]">Not receiving</Link>}
              </div>
              <Link href={`/sites/${s.id}/analytics`} className="block"><Spark values={days.map((d) => x.line.get(d) ?? 0)} color={SPARK[i % SPARK.length]} height={56} /></Link>
              <div className="grid grid-cols-3 gap-2 text-[12.5px] text-muted">
                <div className={cell}>Sessions · 30d<b className="mt-0.5 block text-[18px] text-ink">{short(x.n)}</b></div>
                <div className={cell}>Conv. rate<b className="mt-0.5 block text-[18px] text-ink">{x.n ? `${rate(x.conv, x.n).toFixed(1)}%` : "—"}</b></div>
                <div className={cell}>Recordings<b className="mt-0.5 block text-[18px] text-ink">{s.replay ? x.rec.toLocaleString("en-US") : "Off"}</b></div>
                <Link href={`/sites/${s.id}/seo`} className={`${cell} hover:bg-mint`}>SEO health<b className={`mt-0.5 block text-[18px] ${tone(score, 75, 55)}`}>{score ?? "—"}{score != null && <small className="text-[13px] font-normal text-muted"> /100</small>}</b></Link>
                <Link href={`/sites/${s.id}/geo`} className={`${cell} hover:bg-mint`}>AI search<b className={`mt-0.5 block text-[18px] ${tone(ai, 50, 35)}`}>{ai == null ? "—" : `${ai}%`}</b>{ai != null && <small className="text-[12px]">named</small>}</Link>
                <Link href={`/sites/${s.id}`} className={`${cell} hover:bg-mint`}>Goals<b className="mt-0.5 block text-[18px] text-ink">{s._count.goals}</b></Link>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[["analytics", "Analytics"], ["heatmaps", "Heatmaps"], ["recordings", "Sessions"], ["seo", "SEO"], ["geo", "GEO"]].map(([p, l]) => (
                  <Link key={p} href={`/sites/${s.id}/${p}`} className="chip !py-[5px]">{l}</Link>
                ))}
              </div>
            </div>
          );
        })}

        {edit && (
          <form id="add" action={createSiteAction} className="flex scroll-mt-6 flex-col justify-center gap-2.5 rounded-[18px] border-2 border-dashed border-[#CFE3D5] p-5">
            <div className="text-center">
              <b className="text-[16px] text-accent">+ Add a website</b>
              <p className="text-[13px] text-muted">Paste one line of code, and we start counting.</p>
            </div>
            <select className="input" name="companyId" required aria-label="Company">{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            <input className="input" name="domain" placeholder="example.com or example.com/project-x" required aria-label="Address" />
            <input className="input" name="name" placeholder="Name, e.g. Main website" aria-label="Name" />
            <p className="text-[11.5px] text-muted">A whole domain, or one section of it (a project&apos;s pages under /project-x). Tracking, SEO and GEO then stay inside that section.</p>
            <button className="btn">Add website</button>
          </form>
        )}
      </div>
    </>
  );
}
