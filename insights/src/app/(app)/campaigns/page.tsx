import Link from "next/link";
import { Chart } from "@/components/chart";
import { moneyMapOption } from "@/components/charts";
import { CampaignTable, type CampaignRow } from "@/components/campaign-table";
import { Filters } from "@/components/filters";
import { PageHeader } from "@/components/shell";
import { CurrencySwitch, currencyMode } from "@/components/currency-switch";
import { averageCost, trend, verdict } from "@/lib/campaign-verdict";
import { compact } from "@/lib/format";
import { pageContext, qs, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { campaignTable, campaignTags, campaignWeeks } from "@/lib/queries";
import { canEdit, canFeature } from "@/lib/tenancy";
import { createTagAction, deleteTagAction } from "@/app/actions/tags";

export const metadata = { title: "Campaigns" };

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nice = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
/** "Ramadan | sales | UAE" → "Ramadan", for labels on the chart and in the cards. */
const shortName = (n: string) => n.split(/\s[|·–-]\s/).slice(0, 2).join(" · ").slice(0, 26);

export default async function Campaigns({ searchParams }: { searchParams: Promise<SP> }) {
  const c = await pageContext(searchParams, "campaigns");
  const { scope, range, t } = c;
  const curMode = currencyMode(c.sp, c.client.campaignCurrency);
  const rows = await campaignTable(scope, range, { platform: c.platform, ownCurrency: curMode === "account" });
  // Verdicts and the chart always compare in one currency.
  const base = curMode === "account" ? await campaignTable(scope, range, { platform: c.platform }) : rows;
  const byId = new Map(base.map((x) => [x.id, x]));
  const keep = qs({ days: c.one("days"), from: c.one("from"), to: c.one("to"), cur: c.one("cur") });
  const currencies = [...new Set(rows.map((x) => x.account.currency))];
  const [tagsOf, weeks] = await Promise.all([campaignTags(c.client.id, rows.map((x) => x.id)), campaignWeeks(scope, range.to, rows.map((x) => x.id))]);
  const mayTag = canEdit(c.viewer) && canFeature(c.viewer, "campaigns.tags");

  const useLeads = base.some((x) => x.m.leads > 0);
  const unit = useLeads ? "lead" : "conversion";
  const res = (m: { leads: number; conversions: number }) => (useLeads ? m.leads : m.conversions);
  const totalSpend = base.reduce((s, x) => s + x.m.spend, 0);
  const totalResults = base.reduce((s, x) => s + res(x.m), 0);
  const avg = averageCost(base.map((x) => ({ spend: x.m.spend, results: res(x.m) })));
  const spenders = base.filter((x) => x.m.spend > 0);
  const meanSpend = spenders.length ? totalSpend / spenders.length : 0;

  const table: CampaignRow[] = rows.map((x) => {
    const b = byId.get(x.id) ?? x;
    const w = (weeks.get(x.id) ?? []).map((k) => (useLeads ? k.leads : k.conversions));
    const v = verdict({ spend: b.m.spend, results: res(b.m), weeks: w, active: x.status === "ACTIVE" }, avg, meanSpend);
    const results = res(x.m);
    return {
      id: x.id, name: x.name, href: `/campaigns/${x.id}${keep}`, platform: PLATFORM_META[x.platform].label, color: PLATFORM_META[x.platform].color,
      sub: `${PLATFORM_META[x.platform].label} · ${x.account.company?.name ?? x.account.name}`, tags: tagsOf.get(x.id) ?? [],
      status: x.status, group: x.status !== "ACTIVE" ? "paused" : v === "fix" ? "review" : v === "learning" ? "learning" : "active",
      objective: x.objective.replace(/^OUTCOME_/, "").replace(/_/g, " ").toLowerCase().replace(/^\w/, (s) => s.toUpperCase()),
      currency: curMode === "account" && currencies.length > 1 ? x.currency : "",
      spend: x.m.spend, share: totalSpend ? b.m.spend / totalSpend : 0, impressions: x.m.impressions, clicks: x.m.clicks, ctr: x.m.ctr,
      results, cost: results > 0 ? x.m.spend / results : null,
      costRatio: avg && res(b.m) > 0 ? b.m.spend / res(b.m) / avg : null, roas: x.m.roas, weeks: w, verdict: v,
    };
  });

  // The chart: campaigns that spent and brought results, biggest first.
  const pts = base.filter((x) => x.m.spend > 0 && res(x.m) > 0).slice(0, 40);
  const platforms = [...new Set(pts.map((x) => x.platform))];
  const labelled = new Set([...pts].sort((a, b) => res(b.m) - res(a.m)).slice(0, 3).map((x) => x.id));
  const sorted = pts.map((x) => x.m.spend).sort((a, b) => a - b);
  const medianSpend = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;

  // The cards next to it, each only when the numbers back it.
  const top = [...base].sort((a, b) => res(b.m) - res(a.m)).slice(0, 3).filter((x) => res(x.m) > 0);
  const topShare = totalResults ? top.reduce((s, x) => s + res(x.m), 0) / totalResults : 0;
  const worst = table.filter((r) => r.verdict === "fix").sort((a, b) => b.share - a.share)[0];
  const worstB = worst ? byId.get(worst.id) : undefined;
  const moving = table.filter((r) => r.share >= 0.03).map((r) => ({ r, d: trend(r.weeks) }))
    .filter((x): x is { r: CampaignRow; d: number } => x.d != null && Math.abs(x.d) >= 20)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];

  const tagCounts = new Map<string, number>();
  for (const list of tagsOf.values()) for (const g of list) tagCounts.set(g.id, (tagCounts.get(g.id) ?? 0) + 1);

  return (
    <>
      <PageHeader title={t.campaigns} sub={`${rows.length} campaigns · ${nice(range.from)} → ${nice(range.to)} ${range.to.slice(0, 4)} · ${scope.currency}`}>
        <a className="inline-flex items-center rounded-[10px] border border-line bg-panel px-3.5 py-2 text-[13px] font-semibold hover:bg-mint" href={`/campaigns/export${qs(c.sp)}`}>Download CSV</a>
        {canEdit(c.viewer) && canFeature(c.viewer, "campaigns.create") && <Link className="inline-flex items-center rounded-[10px] bg-forest px-3.5 py-2 text-[13px] font-semibold text-white hover:opacity-90" href="/campaigns/new">+ New campaign</Link>}
        <Filters t={t} entity={c.entityPick} tags={c.tags} freshness={c.freshness} accounts={c.accounts} companies={c.companies} companyId={c.companyId} platform={c.platform} range={range} days={c.one("days")} />
      </PageHeader>
      {currencies.some((x) => x !== scope.currency) && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <CurrencySwitch sp={c.sp} mode={curMode} account={currencies.length === 1 ? currencies[0] : currencies.join(" / ")} reporting={scope.currency} />
          {curMode === "account" && currencies.length > 1 && <span className="text-xs text-amber-700">Accounts use different currencies, so spend can&apos;t be compared row to row — switch to {scope.currency} to compare.</span>}
        </div>
      )}

      {pts.length >= 2 && avg != null && (
        <div className="mb-4 grid gap-4 xl:grid-cols-[1.45fr_1fr]">
          <div className="card !px-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold">Where your money goes</h3>
                <p className="mt-0.5 text-[13px] text-muted">Each circle is a campaign. Bigger means more {unit}s. Above the line, {unit}s cost less than your average.</p>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-muted">
                {platforms.map((p) => <span key={p} className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px]" style={{ background: PLATFORM_META[p].color }} />{PLATFORM_META[p].label}</span>)}
              </div>
            </div>
            <Chart height={330} className="mt-2" option={moneyMapOption(pts.map((x) => ({
              name: shortName(x.name), spend: x.m.spend, cost: x.m.spend / res(x.m), results: res(x.m), color: PLATFORM_META[x.platform].color, label: labelled.has(x.id),
            })), avg, medianSpend, `${scope.currency} per ${unit}`)} />
          </div>
          <div className="flex flex-col gap-3">
            {top.length > 1 && (
              <Insight tone="good" title={`${top.length} campaigns bring ${Math.round(topShare * 100)}% of your ${unit}s`}
                text={`${top.map((x) => shortName(x.name)).join(", ")}.`} href={`/campaigns${qs(c.sp, { camp: top.map((x) => x.id).join(",") })}`} cta="Show them" />
            )}
            {worst && worstB && avg != null && (
              <Insight tone="bad" title={`${shortName(worst.name)} costs ${res(worstB.m) ? `${(worstB.m.spend / res(worstB.m) / avg).toFixed(1)}× your average ${unit}` : `money with no ${unit}s`}`}
                text={`${compact(worstB.m.spend)} ${scope.currency} for ${res(worstB.m).toLocaleString("en-US")} ${unit}s, ${Math.round(worst.share * 100)}% of all spend.`} href={worst.href} cta="Review it" />
            )}
            {moving && (
              <Insight tone={moving.d > 0 ? "good" : "warn"} title={`${shortName(moving.r.name)}: ${unit}s ${moving.d > 0 ? "up" : "down"} ${Math.round(Math.abs(moving.d))}%`}
                text="The last 4 weeks against the 4 before." href={moving.r.href} cta="Open campaign" />
            )}
            <div className="note mt-1 max-w-sm self-start">“Big and cheap? Give it more. Big and costly? Fix it first.”<small>how to read the chart</small></div>
          </div>
        </div>
      )}

      <CampaignTable rows={table} resultLabel={useLeads ? "Leads" : "Conv."} costLabel={useLeads ? "Cost / lead" : "Cost / conv."} tags={c.tags} canTag={mayTag} />

      {canFeature(c.viewer, "campaigns.tags") && (
        <div className="card mt-4 !px-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-[15px] font-semibold">Tags</h3>
            <span className="text-[13px] text-muted">Group campaigns your own way: a product, a season, a team</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {c.tags.map((g) => (
              <form key={g.id} action={deleteTagAction} className="inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[14px]" style={{ background: `${g.color}14`, borderColor: `${g.color}44` }}>
                <input type="hidden" name="id" value={g.id} />
                <i className="h-2.5 w-2.5 rounded-[3px]" style={{ background: g.color }} />
                <a href={qs(c.sp, { tag: g.id })} className="font-semibold hover:underline">{g.name}</a>
                <span className="text-[13px] text-muted">{tagCounts.get(g.id) ?? 0} campaigns</span>
                {mayTag && <button className="text-muted hover:text-bad" title="Delete tag" aria-label={`Delete tag ${g.name}`}>×</button>}
              </form>
            ))}
            {!c.tags.length && <span className="text-sm text-muted">No tags yet.</span>}
            {mayTag && (
              <details className="relative">
                <summary className="cursor-pointer list-none rounded-xl border border-dashed border-brand px-3 py-1.5 text-[14px] font-semibold text-accent">+ New tag</summary>
                <form action={createTagAction} className="absolute z-20 mt-2 flex items-end gap-2 rounded-xl border border-line bg-panel p-3 shadow-lg">
                  <div><label className="label">Name</label><input className="input !w-44" name="name" maxLength={40} required placeholder="e.g. Ramadan" /></div>
                  <div><label className="label">Colour</label><input className="h-9 w-12 rounded border border-line" type="color" name="color" defaultValue="#12B76A" /></div>
                  <button className="btn">Add</button>
                </form>
              </details>
            )}
          </div>
          <p className="mt-3 text-xs text-muted">Tick campaigns in the table and use “Add tag”, or set tags on a campaign&apos;s page. Filter any report by tag from the chips above.</p>
        </div>
      )}
    </>
  );
}

function Insight({ tone, title, text, href, cta }: { tone: "good" | "bad" | "warn"; title: string; text: string; href: string; cta: string }) {
  const ic = { good: ["#E3F7EC", "#0E8A50", "↑"], bad: ["#FDECE8", "#B4432F", "!"], warn: ["#FDF2DC", "#9A6A0C", "◷"] }[tone];
  return (
    <div className="flex gap-3 rounded-2xl border border-line bg-panel p-4">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[15px] font-bold" style={{ background: ic[0], color: ic[1] }}>{ic[2]}</span>
      <div className="min-w-0">
        <b className="block text-[14.5px] leading-snug">{title}</b>
        <p className="mt-1 text-[13px] leading-normal text-muted">{text}</p>
        <Link href={href} className="mt-1.5 inline-block text-[13px] font-semibold text-accent hover:underline">{cta} →</Link>
      </div>
    </div>
  );
}
