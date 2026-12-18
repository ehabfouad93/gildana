import Link from "next/link";
import { notFound } from "next/navigation";
import { Chart } from "@/components/chart";
import { barOption, dayByDayOption, heatOption, lineOption } from "@/components/charts";
import { Story } from "@/components/story";
import { verdict } from "@/lib/campaign-verdict";
import { delta } from "@/lib/metrics";
import { CreativeCard } from "@/components/creative";
import { Filters } from "@/components/filters";
import { KpiGrid, fmtMetric } from "@/components/kpi";
import { NotMeasuredList } from "@/components/not-measured";
import { SplitTestsCard } from "@/components/split-tests-card";
import { PageHeader } from "@/components/shell";
import { DataTable } from "@/components/table";
import { METRIC_COLS, SOURCE_LABEL } from "@/components/table-types";
import { BreakdownSync } from "@/components/breakdown-sync";
import { CampaignEntityFilter } from "@/components/campaign-entity-filter";
import { CurrencySwitch, currencyMode } from "@/components/currency-switch";
import type { EntityFilter } from "@/lib/entity-filter";
import { db } from "@/lib/db";
import { convert, fxTable, fxUpdatedAt } from "@/lib/fx";
import { compact, money } from "@/lib/format";
import { pageContext, qs, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { adSetTable, adTable, audienceInsights, breakdown, daily, keywordTable, leadSegments, placementTable, searchTermTable, splitTests, totals, campaignTags, campaignWeeks, type Scope } from "@/lib/queries";
import { STAGES, STAGE_LABEL, stageOf } from "@/lib/funnel";
import { setCampaignTagsAction, setStageAction } from "@/app/actions/tags";
import { canEdit, canFeature, canUse } from "@/lib/tenancy";
import { SplitTestButton } from "@/components/split-test-button";
import { mrow } from "@/lib/rows";
import { toDate } from "@/lib/dates";
import { DIM_LABEL } from "@/lib/labels";

export const metadata = { title: "Campaign" };


const TABS: readonly (readonly ["adsets" | "ads" | "breakdowns" | "targeting" | "leads" | "keywords" | "search_terms" | "placements", string])[] = [
  ["adsets", "Ad sets"], ["ads", "Ads & creatives"], ["breakdowns", "Breakdowns"], ["targeting", "Targeting & audiences"],
  ["leads", "Leads"], ["keywords", "Keywords"], ["search_terms", "Search terms"], ["placements", "Placements"],
];

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const c = await pageContext(searchParams, "campaigns");
  const { range, prev, t } = c;

  const campaign = await db.campaign.findUnique({ where: { id }, include: { account: { include: { company: true, connection: { select: { isDemo: true } } } } } });
  // Checked against every account the viewer may see — the page's own ad set / ad filter must not hide the campaign.
  if (!campaign || !c.accounts.some((a) => a.id === campaign.accountId)) notFound();
  // Money in the ad account's real currency (as in the platform), or converted into the reporting currency.
  const curMode = currencyMode(c.sp, c.client.campaignCurrency);
  // ?set= / ?ad= narrow the page to some of this campaign's ad sets or ads (an ad wins over an ad set).
  const [allSets, allAds] = await Promise.all([
    db.adSet.findMany({ where: { campaignId: id }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.ad.findMany({ where: { campaignId: id }, orderBy: { name: "asc" }, select: { id: true, name: true, adSetId: true } }),
  ]);
  const idList = (k: string) => c.one(k).split(",").filter(Boolean);
  const fSets = allSets.filter((s) => idList("set").includes(s.id));
  const fAds = allAds.filter((a) => idList("ad").includes(a.id));
  const entity: EntityFilter | undefined = fAds.length
    ? { level: "AD", ids: fAds.map((a) => a.id), adSetIds: [...new Set(fAds.map((a) => a.adSetId))], campaignIds: [id] }
    : fSets.length ? { level: "ADSET", ids: fSets.map((s) => s.id), adSetIds: fSets.map((s) => s.id), campaignIds: [id] } : undefined;
  const filterText = fAds.length ? `Ad: ${fAds.map((a) => a.name).join(", ")}` : fSets.length ? `${fSets.map((s) => s.name).join(", ")}` : "";
  const scope: Scope = { accountIds: [campaign.accountId], currency: curMode === "account" ? campaign.account.currency : c.scope.currency, ...(entity ? { entity } : {}) };
  const [fx, fxDate] = await Promise.all([fxTable(), fxUpdatedAt()]);
  const fxNote = `1 ${c.scope.currency} = ${convert(1, c.scope.currency, campaign.account.currency, fx).toLocaleString("en-US", { maximumFractionDigits: 4 })} ${campaign.account.currency} · ${fxDate ? `rates of ${fxDate.toISOString().slice(0, 10)}` : "approximate rates"}`;
  const isDemo = campaign.account.connection.isDemo;
  const meta = PLATFORM_META[campaign.platform];
  const isGoogle = campaign.platform === "GOOGLE";
  const where = { entityId: id };

  const [cur, before, series] = await Promise.all([
    totals(scope, range, where, "CAMPAIGN"), totals(scope, prev, where, "CAMPAIGN"), daily(scope, range, where, "CAMPAIGN"),
  ]);
  const leadCount = await db.lead.count({ where: { campaignId: id } });
  const kwCount = isGoogle ? await db.keyword.count({ where: { campaignId: id } }) : 0;
  const plCount = isGoogle ? await db.placement.count({ where: { campaignId: id } }) : 0;

  const tabs = TABS.filter(([k]) => {
    // Tabs switched off for this team member are not shown, and can't be opened by URL either.
    if (!canFeature(c.viewer, `campaigns.${k}`)) return false;
    if (k === "leads") return leadCount > 0;
    if (k === "keywords" || k === "search_terms") return kwCount > 0;
    if (k === "placements") return plCount > 0;
    return true;
  });
  const tab = tabs.some(([k]) => k === c.one("tab")) ? c.one("tab") : tabs[0]?.[0] ?? "";
  const mayTest = canEdit(c.viewer) && canFeature(c.viewer, "audiences.create_test");
  const mayTag = canEdit(c.viewer) && canFeature(c.viewer, "campaigns.tags");
  const myTags = (await campaignTags(c.client.id, [id])).get(id) ?? [];
  const keep = { days: c.one("days"), from: c.one("from"), to: c.one("to"), cur: c.one("cur"), set: c.one("set"), ad: c.one("ad") };

  // ── The plain-words story, the verdict, the changes on the chart and the CRM funnel ──
  const camR = curMode === "account" ? await totals({ ...scope, currency: c.scope.currency }, range, where, "CAMPAIGN") : cur;
  const [ws, weekMap, activeCount, changes, openActions] = await Promise.all([
    totals(c.scope, range),
    campaignWeeks(c.scope, range.to, [id]),
    db.campaign.count({ where: { accountId: { in: c.scope.accountIds }, status: "ACTIVE" } }),
    db.action.findMany({ where: { clientId: c.client.id, entityId: { in: [id, ...allSets.map((x) => x.id), ...allAds.map((x) => x.id)] }, status: "applied", decidedAt: { gte: toDate(range.from), lte: new Date(`${range.to}T23:59:59Z`) } }, orderBy: { decidedAt: "asc" }, take: 6 }),
    canUse(c.viewer, "actions") ? db.action.count({ where: { clientId: c.client.id, entityId: { in: [id, ...allSets.map((x) => x.id), ...allAds.map((x) => x.id)] }, status: "proposed" } }) : 0,
  ]);
  const useLeads = cur.leads > 0;
  const unit = useLeads ? "lead" : "conversion";
  const res = (m: { leads: number; conversions: number }) => (useLeads ? m.leads : m.conversions);
  const camCost = res(camR) > 0 ? camR.spend / res(camR) : null;
  const wsCost = res(ws) > 0 ? ws.spend / res(ws) : null;
  const diff = camCost != null && wsCost ? ((camCost - wsCost) / wsCost) * 100 : null;
  const weeksArr = (weekMap.get(id) ?? []).map((k) => (useLeads ? k.leads : k.conversions));
  const v = verdict({ spend: camR.spend, results: res(camR), weeks: weeksArr, active: campaign.status === "ACTIVE" }, wsCost, ws.spend / Math.max(1, activeCount));
  const VB: Record<string, [string, string, string]> = { scale: ["↑ Scale", "#D9F7A8", "#0B2A1F"], keep: ["→ Keep", "#EEF1EE", "#3B4842"], watch: ["◷ Watch", "#FDF2DC", "#9A6A0C"], fix: ["! Fix", "#FDECE8", "#B4432F"], learning: ["· Learning", "#E4F1FC", "#1F6FB0"] };
  const ctrD = delta(cur.ctr, before.ctr);
  const money0 = (n: number) => money(n, scope.currency, 0);
  const lines: { tone: "good" | "bad" | "info"; text: string }[] = [];
  if (camCost != null && diff != null) lines.push({ tone: diff <= 0 ? "good" : "bad", text: `${res(cur).toLocaleString("en-US")} ${unit}s at ${money0(res(cur) ? cur.spend / res(cur) : 0)} each, ${Math.abs(Math.round(diff))}% ${diff <= 0 ? "below" : "above"} your average.` });
  if (cur.frequency != null && cur.frequency >= 3.5) lines.push({ tone: "bad", text: `People saw these ads ${cur.frequency.toFixed(1)} times on average — watch for tired creatives.` });
  if (ctrD != null && Math.abs(ctrD) >= 15) lines.push({ tone: ctrD > 0 ? "good" : "bad", text: `Clicks per view ${ctrD > 0 ? "rose" : "fell"} ${Math.abs(Math.round(ctrD))}% against the period before.` });

  // From view to sale: ad numbers, then what the CRM knows about this campaign's leads.
  const crm = canUse(c.viewer, "customers") && leadCount > 0
    ? await (async () => {
      const ids = (await db.lead.findMany({ where: { campaignId: id, customerId: { not: null } }, select: { customerId: true }, distinct: ["customerId"] })).map((l) => l.customerId!);
      if (!ids.length) return null;
      return db.customer.findMany({ where: { clientId: c.client.id, id: { in: ids } }, select: { stage: true } });
    })().catch(() => null)
    : null;
  const stageN = (list: string[]) => (crm ?? []).filter((g) => list.includes(g.stage)).length;
  const qualified = stageN(["qualified", "meeting_booked", "meeting_attended", "reservation", "purchase", "owner"]);
  const sold = stageN(["purchase", "owner"]);
  if (sold > 0) lines.push({ tone: "info", text: `${sold} ${sold === 1 ? "sale" : "sales"} so far from these ${unit}s (from your CRM).` });
  const funnel = [
    { k: "Impressions", n: cur.impressions, color: "#12B76A", note: "" },
    { k: "Clicks", n: cur.clicks, color: "#0E9384", note: cur.ctr != null ? `${cur.ctr.toFixed(2)}% clicked` : "" },
    { k: useLeads ? "Leads" : "Conversions", n: res(cur), color: "#2ED3B7", note: cur.clicks ? `${((res(cur) / cur.clicks) * 100).toFixed(1)}% of clicks` : "" },
    ...(crm && res(cur) ? [
      { k: "Qualified", n: qualified, color: "#3B9EEB", note: `${Math.round((qualified / Math.max(1, leadCount)) * 100)}% of leads · CRM` },
      { k: "Sold", n: sold, color: "#F3B547", note: "CRM" },
    ] : []),
  ];
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dl = (d: string) => `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]}`;
  const KIND_TEXT: Record<string, string> = { pause: "Paused", start: "Switched on", budget: "Budget changed", launch: "Launched" };
  const marks = changes.map((a, i) => ({ a, n: i + 1, at: series.findIndex((d) => d.date === a.decidedAt!.toISOString().slice(0, 10)) })).filter((x) => x.at >= 0);

  return (
    <>
      <PageHeader title={campaign.name}
        crumbs={[{ label: "Campaigns", href: `/campaigns${qs({ days: c.one("days"), from: c.one("from"), to: c.one("to") })}` }, { label: meta.label, href: `/campaigns?platform=${meta.slug}` }, { label: campaign.name }]}
        before={<span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-[13px] font-semibold"><i className="h-2 w-2 rounded-full" style={{ background: meta.color }} />{meta.label}</span>}
        badges={<>
          <span className={`rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${campaign.status === "ACTIVE" ? "bg-[#E3F7EC] text-good" : "bg-[#EEF1EE] text-[#55625B]"}`}>{campaign.status === "ACTIVE" ? "Active" : campaign.status ? campaign.status.charAt(0) + campaign.status.slice(1).toLowerCase() : "—"}</span>
          <span className="rounded-full px-2.5 py-0.5 text-[13px] font-semibold" style={{ background: VB[v][1], color: VB[v][2] }}>{VB[v][0]}</span>
        </>}
        share={canFeature(c.viewer, "campaigns.share") ? `/reports?campaign=${id}` : false}
        sub={[campaign.account.name, campaign.account.company?.name, campaign.objective && `${campaign.objective.replace(/^OUTCOME_/, "").replace(/_/g, " ").toLowerCase()} objective`, campaign.dailyBudget && `${money(Number(campaign.dailyBudget), campaign.account.currency, 0)} a day`, campaign.startDate && `running since ${dl(campaign.startDate.toISOString().slice(0, 10))}`].filter(Boolean).join(" · ")}>
        {campaign.platform === "META" && canEdit(c.viewer) && canFeature(c.viewer, "campaigns.create") && <Link href={`/campaigns/new?from=${id}`} className="inline-flex items-center rounded-[10px] border border-line bg-panel px-3.5 py-2 text-[13px] font-semibold hover:bg-mint no-print">Copy as new campaign</Link>}
        <Filters t={t} companies={[]} range={range} days={c.one("days")} showPlatform={false} extra={{ tab }} />
      </PageHeader>
      <div className="-mt-2 mb-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        <CurrencySwitch sp={c.sp} mode={curMode} account={campaign.account.currency} reporting={c.scope.currency} rate={fxNote} />
        {canFeature(c.viewer, "campaigns.tags") && (c.tags.length > 0 || myTags.length > 0) && (
          <form action={setCampaignTagsAction} className="no-print flex flex-wrap items-center gap-1.5 text-[13px]">
            <input type="hidden" name="campaignId" value={id} />
            <span className="me-1 text-muted">Tags</span>
            {c.tags.map((g) => (
              <label key={g.id} className="cursor-pointer rounded-lg border border-line bg-panel px-2.5 py-1 has-[:checked]:border-[#BFE7CF] has-[:checked]:bg-[#E3F7EC] has-[:checked]:font-semibold has-[:checked]:text-good">
                <input type="checkbox" className="sr-only" name="tagId" value={g.id} defaultChecked={myTags.some((x) => x.id === g.id)} disabled={!mayTag} />{g.name}
              </label>
            ))}
            {mayTag && <button className="grid h-7 w-7 place-items-center rounded-lg border border-dashed border-line text-accent" title="Save tags">✓</button>}
          </form>
        )}
      </div>

      <div className="space-y-4">
        {(lines.length > 0 || camCost != null) && (
          <Story kick="In plain words"
            title={camCost == null ? <>This campaign spent {money0(cur.spend)} and has <em>no {unit}s</em> yet.</>
              : diff != null && diff <= -10 ? <>One of your <em>cheaper {unit} sources</em>{v === "scale" ? ", and it still has room to grow." : " this period."}</>
              : diff != null && diff >= 20 ? <>Each {unit} here costs <em>{Math.round(diff)}% more</em> than your average.</>
              : <>Costs here are <em>close to your average</em>.</>}
            lines={lines}
            actions={<>
              <Link href={`/campaigns/${id}${qs(keep, { tab: "ads" })}`} className="rounded-[10px] bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:opacity-90">See its ads</Link>
              {openActions > 0 && <Link href="/actions" className="rounded-[10px] border border-line bg-panel px-3 py-1.5 text-[13px] font-semibold hover:bg-mint">{openActions} {openActions === 1 ? "suggestion" : "suggestions"} to review</Link>}
            </>} />
        )}

        <KpiGrid cur={cur} prev={before} series={series} currency={scope.currency} t={t} keys={["spend", "impressions", "reach", "clicks", "ctr", "cpc", "cpm", "frequency", "conversions", "leads", "cpl", "roas"]} />

        <div className="grid gap-4 xl:grid-cols-[1.7fr_1fr]">
          <div className="card !px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold">Day by day</h3>
              <div className="flex flex-wrap gap-3.5 text-xs text-muted">
                <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-[3px] bg-[#7DD8A8]" />{t.spendLabel}</span>
                <span className="flex items-center gap-1.5"><i className="h-[3px] w-3 rounded bg-[#F3B547]" />{useLeads ? t.cpl : t.cpa}</span>
                <span className="flex items-center gap-1.5"><i className="h-[3px] w-3 rounded bg-[#3B9EEB]" />{t.ctr}</span>
                {marks.length > 0 && <span className="flex items-center gap-1.5"><i className="h-[9px] w-[9px] rounded-full bg-ink" />Changes</span>}
              </div>
            </div>
            <Chart height={280} option={dayByDayOption(series.map((d) => dl(d.date)), series.map((d) => d.spend), series.map((d) => (useLeads ? d.cpl : d.cpa)), series.map((d) => d.ctr), marks.map((m) => ({ at: m.at, n: m.n })), [t.spendLabel, useLeads ? t.cpl : t.cpa, t.ctr])} />
            {marks.length > 0 && (
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                {marks.slice(0, 3).map((m) => (
                  <div key={m.a.id} className="flex items-center gap-2.5 rounded-xl bg-bg px-3 py-2 text-[13px]">
                    <b className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-ink text-[11px] text-white">{m.n}</b>
                    <span className="truncate">{KIND_TEXT[m.a.kind] ?? m.a.kind} · {m.a.entityName}</span>
                    <small className="ms-auto shrink-0 text-[11px] text-muted">{dl(m.a.decidedAt!.toISOString().slice(0, 10))}</small>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="card !px-5">
            <div className="flex items-center justify-between"><h3 className="text-[15px] font-semibold">From view to sale</h3><span className="text-[13px] text-muted">{crm ? "ads + CRM" : "ads"}</span></div>
            <div className="mt-4 grid gap-3">
              {funnel.map((f) => (
                <div key={f.k} className="grid grid-cols-[86px_1fr] items-start gap-3">
                  <span className="pt-1.5 text-[13.5px]">{f.k}</span>
                  <div>
                    <div className="h-8 overflow-hidden rounded-lg bg-[#F0F2EE]">
                      <div className="flex h-full min-w-[56px] items-center rounded-lg px-3 text-[13px] font-bold italic text-white" style={{ width: `${funnel[0].n ? Math.max(14, Math.min(100, Math.pow(f.n / funnel[0].n, 0.16) * 100)) : 14}%`, background: f.color }}>
                        {f.n >= 10000 ? compact(f.n) : f.n.toLocaleString("en-US")}
                      </div>
                    </div>
                    {f.note && <small className="mt-1 block text-xs text-muted">{f.note}</small>}
                  </div>
                </div>
              ))}
            </div>
            {crm && <p className="mt-4 text-xs text-muted">Qualified and sold come from your CRM, matched to this campaign&apos;s leads.</p>}
          </div>
        </div>

        <nav className="no-print flex flex-wrap items-end gap-1 border-b border-line">
          {tabs.map(([k, label]) => (
            <Link key={k} href={`/campaigns/${id}${qs(keep, { tab: k })}`}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === k ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}>
              {k === "adsets" ? meta.adSetLabel : label}
            </Link>
          ))}
          <CampaignEntityFilter key={`${c.one("set")}|${c.one("ad")}`} adSetLabel={meta.adSetLabel} adSets={allSets} ads={allAds} />
        </nav>
        {filterText && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/40 bg-accent/5 px-3 py-2 text-sm">
            <span className="text-muted">Showing only</span><b className="truncate">{filterText}</b>
            <span className="text-muted">— the numbers above and every tab follow this.</span>
            <Link className="ms-auto text-accent hover:underline" href={`/campaigns/${id}${qs(keep, { tab, set: undefined, ad: undefined })}`} scroll={false}>Show the whole campaign</Link>
          </div>
        )}

        {tab === "adsets" && <AdSetsTab />}
        {tab === "ads" && <AdsTab />}
        {tab === "breakdowns" && <>{canFeature(c.viewer, "general.sync_breakdowns") && <BreakdownSync accountIds={[campaign.accountId]} module="campaigns" path={`/campaigns/${id}`} />}<BreakdownsTab /></>}
        {tab === "targeting" && <TargetingTab />}
        {tab === "leads" && <LeadsTab />}
        {tab === "keywords" && <KeywordsTab />}
        {tab === "search_terms" && <SearchTermsTab />}
        {tab === "placements" && <PlacementsTab />}
      </div>
    </>
  );

  async function AdSetsTab() {
    const sets = await adSetTable(scope, range, id);
    return (
      <div className="card">
        <DataTable currency={scope.currency} initialSort="spend" csvName={`${meta.slug}-adsets`}
          cols={[{ key: "name", label: meta.adSetLabel, href: "href", sub: "sub", wrap: true }, { key: "status", label: t.status }, { key: "goal", label: "Optimisation" }, ...METRIC_COLS]}
          rows={sets.map((s) => ({
            // Clicking an ad set opens its ads only.
            name: s.name, href: `/campaigns/${id}${qs(keep, { tab: "ads", set: s.id, ad: undefined })}`, status: s.status, goal: s.optimizationGoal,
            sub: s.targeting.filter((x) => ["interest", "keyword", "job_title", "audience", "lookalike"].includes(x.type)).slice(0, 4).map((x) => (x.exclude ? `−${x.value}` : x.value)).join(" · "),
            ...mrow(s.m),
          }))} />
      </div>
    );
  }

  async function AdsTab() {
    const ads = await adTable(scope, range, id);
    const cur = scope.currency;
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {ads.map((a) => (
            <CreativeCard key={a.id} ad={{
              id: a.id, platform: a.platform, name: a.name, format: a.format, headline: a.headline, body: a.body, cta: a.cta,
              thumbUrl: a.thumbUrl, landingUrl: a.landingUrl, adSet: a.adSet.name,
              hasLivePreview: a.platform === "META" && !isDemo,
              stats: [
                { label: "Spend", value: fmtMetric("spend", a.m.spend, cur) }, { label: "CTR", value: fmtMetric("ctr", a.m.ctr, cur) },
                { label: "Leads", value: fmtMetric("leads", a.m.leads, cur) }, { label: "Clicks", value: fmtMetric("clicks", a.m.clicks, cur) },
                { label: "CPC", value: fmtMetric("cpc", a.m.cpc, cur) }, { label: "CPL", value: fmtMetric("cpl", a.m.cpl, cur) },
              ],
            }} />
          ))}
        </div>
        <div className="card">
          <DataTable currency={scope.currency} initialSort="spend" csvName={`${meta.slug}-ads`}
            cols={[{ key: "name", label: "Ad", href: "href", sub: "sub", wrap: true }, { key: "format", label: "Format" }, { key: "status", label: t.status }, ...METRIC_COLS]}
            rows={ads.map((a) => ({ name: a.name, href: `/campaigns/${id}${qs(keep, { tab: "ads", ad: a.id, set: undefined })}`, sub: a.adSet.name, format: a.format, status: a.status, ...mrow(a.m) }))} />
          <p className="mt-2 text-xs text-muted">Click an ad&apos;s name to see only that ad&apos;s numbers and breakdowns.</p>
        </div>
      </div>
    );
  }

  async function BreakdownsTab() {
    const dims = (await db.statBreakdown.findMany({ where: { campaignId: id, level: "CAMPAIGN" }, distinct: ["dimension"], select: { dimension: true } })).map((d) => d.dimension);
    const data = await Promise.all(dims.map(async (d) => ({ d, rows: await breakdown(scope, range, d, { campaignId: id }) })));
    const order = ["age", "gender", "age_gender", "customer_segment", "country", "region", "device", "placement", "network", "hour", "frequency", "asset_title", "asset_body", "asset_image", "asset_video", "asset_cta"];
    data.sort((a, b) => (order.indexOf(a.d) + 99) % 99 - (order.indexOf(b.d) + 99) % 99);
    if (entity && !data.some((x) => x.rows.length)) {
      return <div className="card text-sm text-muted">No breakdown is stored yet for {entity.level === "AD" ? "this ad's ad set" : `the selected ${meta.adSetLabel.toLowerCase()}`}. Breakdowns per ad set are filled in by the full refresh — press “Sync breakdowns now” above and come back in a few minutes.</div>;
    }
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        {entity?.level === "AD" && <p className="text-xs text-muted lg:col-span-2">Breakdowns are stored per ad set, so these are for the whole ad set of the selected ad.</p>}
        {data.map(({ d, rows }) => {
          if (d === "age_gender") {
            const ages = [...new Set(rows.map((r) => r.value.split("|")[0]))].sort();
            const genders = [...new Set(rows.map((r) => r.value.split("|")[1]))].sort();
            const cells = rows.map((r) => { const [a, g] = r.value.split("|"); return [ages.indexOf(a), genders.indexOf(g), r.m.leads || r.m.clicks] as [number, number, number]; });
            return (
              <div key={d} className="card lg:col-span-2">
                <h3 className="mb-2 text-sm font-semibold">{DIM_LABEL[d]} — {cur.leads ? "leads" : "clicks"}</h3>
                <Chart height={220} option={heatOption(ages, genders, cells, cur.leads ? "Leads" : "Clicks")} />
              </div>
            );
          }
          const sorted = d === "hour" || d === "age" ? [...rows].sort((a, b) => a.value.localeCompare(b.value)) : rows;
          return (
            <div key={d} className={`card ${d === "hour" || d === "placement" ? "lg:col-span-2" : ""}`}>
              <h3 className="mb-2 text-sm font-semibold">{DIM_LABEL[d] ?? d}</h3>
              <Chart height={200} option={barOption(sorted.map((r) => r.value), [
                { name: t.spendLabel, data: sorted.map((r) => r.m.spend), color: meta.color },
                { name: cur.leads ? t.leads : t.conversions, data: sorted.map((r) => (cur.leads ? r.m.leads : r.m.conversions)), color: "#12B76A" },
              ])} />
              <DataTable search={false} currency={scope.currency} initialSort="spend"
                cols={[{ key: "bucket", label: DIM_LABEL[d] ?? d }, { key: "spend", label: "Spend", fmt: "money" }, { key: "impressions", label: "Impr.", fmt: "compact" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }, { key: "share", label: "Spend %", fmt: "pct" }]}
                rows={sorted.map((r) => ({ ...mrow(r.m), bucket: r.value, share: cur.spend ? (r.m.spend / cur.spend) * 100 : null }))} />
            </div>
          );
        })}
        {!data.length && <div className="card text-sm text-muted">{t.noData}</div>}
      </div>
    );
  }

  async function TargetingTab() {
    const [{ rows, notMeasured }, sets, tests, testViews] = await Promise.all([
      audienceInsights(scope, range, { campaignId: id }), adSetTable(scope, range, id),
      db.interestTest.findMany({ where: { campaignId: id }, orderBy: { createdAt: "desc" } }),
      splitTests(c.scope, { campaignId: id }, (n) => money(n, c.scope.currency)),
    ]);
    const ORDER = ["interest", "behavior", "audience", "lookalike", "keyword", "job_title", "seniority", "industry", "company_size", "demographic", "age", "gender", "geo", "language", "placement", "device"];
    const segRows = rows.filter((r) => r.source !== "setting");
    const types = [...new Set(segRows.map((p) => p.type))].sort((a, b) => (ORDER.indexOf(a) + 99) % 99 - (ORDER.indexOf(b) + 99) % 99);
    const settings = rows.filter((r) => r.source === "setting");
    const unit = meta.adSetLabel.toLowerCase().replace(/s$/, "");
    const testedSource = new Set(tests.filter((t) => t.status !== "failed").map((t) => t.sourceAdSetId));
    return (
      <div className="space-y-4">
        <div className="card text-sm text-muted">
          Only <b className="text-ink">exact</b> results are shown{campaign!.platform === "META" ? `. Meta reports results per ${unit}, not per interest, so an interest has a number only when a ${unit} targets it alone` : ""}:
          {campaign!.platform !== "META" && <> <span className="pill bg-green-100 text-good">Reported</span> by {meta.label} per segment,</>}
          {" "}<span className="pill bg-blue-100 text-blue-800">Tested</span> in a split test created here, or <span className="pill bg-emerald-100 text-emerald-800">Measured</span> from a {unit} with that one option. Nothing is estimated.
        </div>
        {types.map((ty) => (
          <div key={ty} className="card">
            <h3 className="mb-2 text-sm font-semibold capitalize">{ty.replace(/_/g, " ")}</h3>
            <DataTable search={false} currency={scope.currency} initialSort="spend"
              cols={[{ key: "option", label: "Option", wrap: true, sub: "note" }, { key: "source", label: "Source", fmt: "badge" }, { key: "adSets", label: meta.adSetLabel, fmt: "num" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "cpc", label: "CPC", fmt: "money2" }, { key: "leads", label: "Leads", fmt: "num" }, { key: "cpl", label: "CPL", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
              rows={segRows.filter((p) => p.type === ty).map((p) => ({ ...mrow(p.m), option: p.value, source: SOURCE_LABEL[p.source], note: p.note, adSets: p.adSets }))} />
          </div>
        ))}
        <NotMeasuredList items={notMeasured} canTest={mayTest} unit={unit} />
        {settings.length > 0 && (
          <div className="card">
            <h3 className="mb-2 text-sm font-semibold">Delivery settings</h3>
            <p className="mb-2 text-xs text-muted">Age, gender, location and placement choices, with the results of the {meta.adSetLabel.toLowerCase()} using them. Their actual split is on the Breakdowns tab.</p>
            <DataTable search={false} currency={scope.currency} initialSort="spend"
              cols={[{ key: "type", label: "Setting" }, { key: "option", label: "Value", wrap: true }, { key: "adSets", label: meta.adSetLabel, fmt: "num" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "leads", label: "Leads", fmt: "num" }, { key: "cpl", label: "CPL", fmt: "money2" }]}
              rows={settings.map((p) => ({ ...mrow(p.m), type: p.type.replace(/_/g, " "), option: p.value, adSets: p.adSets }))} />
          </div>
        )}
        {campaign!.platform === "META" && canFeature(c.viewer, "audiences.suggestions") && (
          <div className="card flex flex-wrap items-center gap-3 text-sm">
            <span>What to scale, stop and test next for this campaign — from your history, Claude and OpenAI.</span>
            <Link className="btn ms-auto" href={`/audiences?v=suggest&camp=${id}`}>Suggestions for this campaign →</Link>
          </div>
        )}
        <SplitTestsCard tests={testViews} currency={c.scope.currency} canPause={canEdit(c.viewer) && canFeature(c.viewer, "audiences.pause_losers")} />
        <div className="card">
          <h3 className="mb-3 text-sm font-semibold">Full targeting per {unit}</h3>
          <div className="space-y-4">
            {sets.map((s) => {
              const splittable = campaign!.platform === "META" && mayTest && !testedSource.has(s.id) && s.targeting.filter((x) => !x.exclude && (x.type === "interest" || x.type === "behavior")).length >= 2;
              return (
                <div key={s.id} className="rounded-lg border border-line p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      {s.name}
                      {canFeature(c.viewer, "campaigns.tags") && (
                        <form action={setStageAction} className="flex items-center gap-1 text-xs font-normal">
                          <input type="hidden" name="adSetId" value={s.id} />
                          <select name="stage" defaultValue={s.funnelStageManual} className="rounded border border-line bg-panel px-1 py-0.5" disabled={!mayTag} aria-label="Funnel stage">
                            <option value="">{STAGE_LABEL[stageOf({ funnelStage: s.funnelStage, funnelStageManual: "" })]} (detected)</option>
                            {STAGES.map((k) => <option key={k} value={k}>{STAGE_LABEL[k]}</option>)}
                          </select>
                          {mayTag && <button className="text-accent hover:underline">Set</button>}
                        </form>
                      )}
                    </div>
                    <div className="text-xs text-muted tabular-nums">
                      {fmtMetric("spend", s.m.spend, scope.currency)} · {fmtMetric("leads", s.m.leads, scope.currency)} leads · CPL {fmtMetric("cpl", s.m.cpl, scope.currency)} · CTR {fmtMetric("ctr", s.m.ctr, scope.currency)}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {s.targeting.map((x) => (
                      <span key={x.id} className={`pill ${x.exclude ? "bg-red-50 text-bad line-through" : "bg-bg text-ink"}`}>
                        <span className="me-1 text-muted">{x.type.replace(/_/g, " ")}:</span>{x.value}
                      </span>
                    ))}
                  </div>
                  {splittable && (
                    <div className="mt-2">
                      <SplitTestButton adSetId={s.id} currency={campaign!.account.currency}
                        dailyBudget={s.dailyBudget ? Number(s.dailyBudget) : null}
                        interests={s.targeting.filter((x) => !x.exclude && (x.type === "interest" || x.type === "behavior")).map((x) => ({ id: x.id, value: x.value }))} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  async function LeadsTab() {
    const leads = await db.lead.findMany({
      where: { campaignId: id, createdAt: { gte: toDate(range.from), lt: new Date(toDate(range.to).getTime() + 86_400_000) }, ...(entity?.level === "AD" ? { adId: { in: entity.ids } } : entity ? { adSetId: { in: entity.ids } } : {}) },
      orderBy: { createdAt: "desc" }, take: 2000,
    });
    const sets = await db.adSet.findMany({ where: { campaignId: id }, select: { id: true, name: true } });
    const ads = await db.ad.findMany({ where: { campaignId: id }, select: { id: true, name: true } });
    const segs = await leadSegments(scope, sets.map((x) => x.id));
    const setName = new Map(sets.map((s) => [s.id, s.name]));
    const adName = new Map(ads.map((a) => [a.id, a.name]));
    const fieldKeys = [...new Set(leads.flatMap((l) => Object.keys(l.fields as object)))].slice(0, 6);
    // Exact when the ad set has one interest; otherwise the lead belongs to the mix as a whole.
    const segText = (sid: string | null) => {
      const x = sid ? segs.get(sid) : undefined;
      return !x ? "" : x.exact ?? (x.mixed.length ? `Mixed: ${x.mixed.join(" · ")}` : "");
    };
    const perSegment = new Map<string, number>();
    let mixedLeads = 0;
    for (const l of leads) {
      const x = l.adSetId ? segs.get(l.adSetId) : undefined;
      if (x?.exact) perSegment.set(x.exact, (perSegment.get(x.exact) ?? 0) + 1);
      else if (x?.mixed.length) mixedLeads++;
    }
    const bySet = new Map<string, number>();
    leads.forEach((l) => l.adSetId && bySet.set(l.adSetId, (bySet.get(l.adSetId) ?? 0) + 1));
    return (
      <div className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="card">
            <h3 className="mb-2 text-sm font-semibold">Leads by interest / audience</h3>
            <p className="mb-2 text-xs text-muted">Exact counts only: leads from a {meta.adSetLabel.toLowerCase().replace(/s$/, "")} that targets one interest or audience.{mixedLeads > 0 && ` ${mixedLeads} lead${mixedLeads > 1 ? "s" : ""} came from mixed ${meta.adSetLabel.toLowerCase()} and can't be assigned to a single interest.`}</p>
            <DataTable search={false} initialSort="n" cols={[{ key: "seg", label: "Segment", wrap: true }, { key: "n", label: "Leads", fmt: "num" }]}
              rows={[...perSegment.entries()].map(([seg, n]) => ({ seg, n }))} />
          </div>
          <div className="card">
            <h3 className="mb-2 text-sm font-semibold">Leads by {meta.adSetLabel.toLowerCase().replace(/s$/, "")}</h3>
            <DataTable search={false} cols={[{ key: "set", label: meta.adSetLabel, sub: "targeting", wrap: true }, { key: "n", label: "Leads", fmt: "num" }]}
              initialSort="n" rows={[...bySet.entries()].map(([sid, n]) => ({ set: setName.get(sid) ?? "—", n, targeting: segText(sid) }))} />
          </div>
        </div>
        <div className="card">
          <h3 className="mb-2 text-sm font-semibold">Leads ({leads.length})</h3>
          <DataTable csvName="leads" limit={100}
            cols={[{ key: "createdAt", label: "Received" }, ...fieldKeys.map((k) => ({ key: k, label: k.replace(/_/g, " ") })), { key: "set", label: meta.adSetLabel }, { key: "ad", label: "Ad" }, { key: "interests", label: "Targeting", wrap: true }]}
            rows={leads.map((l) => ({
              createdAt: l.createdAt.toISOString().replace("T", " ").slice(0, 16), ...(l.fields as Record<string, string>),
              set: l.adSetId ? setName.get(l.adSetId) ?? "" : "", ad: l.adId ? adName.get(l.adId) ?? "" : "", interests: segText(l.adSetId),
            }))} />
        </div>
      </div>
    );
  }

  async function KeywordsTab() {
    const rows = await keywordTable(scope, range, id);
    return (
      <div className="card">
        <DataTable currency={scope.currency} initialSort="spend" csvName="keywords"
          cols={[{ key: "text", label: "Keyword" }, { key: "matchType", label: "Match" }, { key: "qs", label: "Quality score", fmt: "dec" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "impressions", label: "Impr.", fmt: "compact" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "cpc", label: "CPC", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }, { key: "convRate", label: "Conv. rate", fmt: "pct" }]}
          rows={rows.map((r) => ({ text: r.text, matchType: r.matchType, qs: r.qs, ...mrow(r.m) }))} />
      </div>
    );
  }

  async function SearchTermsTab() {
    const rows = await searchTermTable(scope, range, id);
    return (
      <div className="card">
        <DataTable currency={scope.currency} initialSort="spend" csvName="search-terms"
          cols={[{ key: "term", label: "Search term", wrap: true }, { key: "keywordText", label: "Matched keyword" }, { key: "matchType", label: "Match" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "cpc", label: "CPC", fmt: "money2" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
          rows={rows.map((r) => ({ term: r.term, keywordText: r.keywordText, matchType: r.matchType, ...mrow(r.m) }))} />
      </div>
    );
  }

  async function PlacementsTab() {
    const rows = await placementTable(scope, range, id);
    return (
      <div className="card">
        <p className="mb-3 text-sm text-muted">Where Display, YouTube and app traffic was served, and what each placement delivered.</p>
        <DataTable currency={scope.currency} initialSort="spend" csvName="placements"
          cols={[{ key: "display", label: "Placement", sub: "target", wrap: true }, { key: "kind", label: "Type" }, { key: "spend", label: "Spend", fmt: "money" }, { key: "impressions", label: "Impr.", fmt: "compact" }, { key: "clicks", label: "Clicks", fmt: "num" }, { key: "ctr", label: "CTR", fmt: "pct" }, { key: "conversions", label: "Conv.", fmt: "num" }, { key: "cpa", label: "CPA", fmt: "money2" }]}
          rows={rows.map((r) => ({ display: r.display || r.target, target: r.target, kind: r.kind.replace(/_/g, " "), ...mrow(r.m) }))} />
      </div>
    );
  }
}
