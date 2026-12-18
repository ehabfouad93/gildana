import Link from "next/link";
import { siteLabel } from "@/lib/site-origin";
import { notFound } from "next/navigation";
import { Chart } from "@/components/chart";
import { barOption, donutTotalOption, lineOption } from "@/components/charts";
import { StatCard } from "@/components/bits";
import { Filters } from "@/components/filters";
import { SiteNav } from "@/components/site-nav";
import { DataTable } from "@/components/table";
import type { Col } from "@/components/table-types";
import { delta } from "@/lib/metrics";
import { pageContext, qs, type SP } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { WEB_DIM_LABEL as DIM_LABEL, actionParam, parseSegment, segmentParam, siteForClient, webAdsJoin, webBy, webDaily, webEvents, webFunnel, webPages, webRealtime, webTotals, withPart, type SessionAction, type SessionFilter, type WebDim, type WebTotals } from "@/lib/web";
import { visibleCompanies } from "@/lib/tenancy";

export const metadata = { title: "Website analytics" };

const TABS = { overview: "Overview", acquisition: "Acquisition", ads: "Ads → site", pages: "Pages", audience: "Audience", events: "Events", funnel: "Funnel" } as const;

/** Each number links to the sessions behind it (hAll / hEngaged / hBounced / hConverted on the row). */
const WEB_COLS: Col[] = [
  { key: "users", label: "Users", fmt: "num", href: "hAll" }, { key: "sessions", label: "Sessions", fmt: "num", href: "hAll" }, { key: "engaged", label: "Engaged", fmt: "num", href: "hEngaged" },
  { key: "bounceRate", label: "Bounce", fmt: "pct", href: "hBounced" }, { key: "pagesPerSession", label: "Pages / sess.", fmt: "dec" }, { key: "avgDuration", label: "Avg. sec", fmt: "num" },
  { key: "conversions", label: "Conv.", fmt: "num", href: "hConverted" }, { key: "convRate", label: "Conv. rate", fmt: "pct", href: "hConverted" },
];

const fmtDur = (s: number | null) => (s == null ? "—" : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);

export default async function Analytics({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const c = await pageContext(searchParams, "sites");
  const site = await siteForClient(c.client.id, id, visibleCompanies(c.viewer));
  if (!site) notFound();
  const { range, prev, t } = c;
  const tab = (c.one("tab") in TABS ? c.one("tab") : "overview") as keyof typeof TABS;
  const seg = parseSegment(c.one("seg"));
  const segQ = segmentParam(seg);
  /** The sessions behind a number: this segment (plus `extra`), a filter, and/or something they did. */
  const sessionsHref = (filter: SessionFilter = "all", extra: { dim: WebDim; value: string } | null = null, action: SessionAction | null = null) => {
    const u = new URLSearchParams({ from: range.from, to: range.to });
    const sq = segmentParam(extra ? withPart(seg, extra.dim, extra.value) : seg);
    if (sq) u.set("seg", sq);
    if (filter !== "all") u.set("f", filter);
    if (action) u.set("do", actionParam(action));
    return `/sites/${id}/recordings?${u}`;
  };
  /** Limit the analysis to this row (added to the current segment). */
  const drillHref = (dim: WebDim, value: string) => qs(c.sp, { tab: "overview", dim: undefined, seg: segmentParam(withPart(seg, dim, value)) });
  const rowLinks = (dim: WebDim, value: string) => ({
    hKey: drillHref(dim, value), hAll: sessionsHref("all", { dim, value }), hEngaged: sessionsHref("engaged", { dim, value }),
    hBounced: sessionsHref("bounced", { dim, value }), hConverted: sessionsHref("converted", { dim, value }),
  });

  return (
    <>
      <SiteNav id={id} active="/analytics" name={site.name} domain={siteLabel(site)} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <nav className="flex flex-wrap gap-1">
          {Object.entries(TABS).map(([k, label]) => (
            <Link key={k} href={qs(c.sp, { tab: k })} className={`chip !py-[5px] ${k === tab ? "chip-on" : ""}`}>{label}</Link>
          ))}
        </nav>
        <Filters t={t} companies={[]} range={range} days={c.one("days")} showPlatform={false} extra={{ tab, ...(c.one("steps") ? { steps: c.one("steps") } : {}), ...(c.one("dim") ? { dim: c.one("dim") } : {}), ...(segQ ? { seg: segQ } : {}) }} />
      </div>
      {seg.length > 0 ? (
        <div className="card mb-4 flex flex-wrap items-center gap-2 !py-3 text-sm">
          <span className="text-muted">Showing only</span>
          {seg.map((x) => (
            <Link key={x.dim} href={qs(c.sp, { seg: segmentParam(seg.filter((y) => y.dim !== x.dim)) })} title="Remove this condition" className="pill bg-accent/10 text-ink hover:bg-accent/20">
              {DIM_LABEL[x.dim]} = <b className="ms-1">{x.value}</b><span className="ms-1.5 text-muted">✕</span>
            </Link>
          ))}
          <Link href={qs(c.sp, { seg: undefined })} className="text-xs text-muted underline hover:text-ink">Show all traffic</Link>
          <Link href={sessionsHref()} className="btn-ghost ms-auto !py-1 text-xs">See these sessions →</Link>
        </div>
      ) : tab !== "funnel" && tab !== "ads" ? (
        <p className="mb-3 text-xs text-muted">Click a name (channel, source, page…) to analyse only that traffic; click a number to see the sessions behind it and what each visitor did.</p>
      ) : null}
      {tab === "overview" && <Overview />}
      {tab === "acquisition" && <Breakdown dims={["channel", "source", "medium", "campaign", "referrer"]} />}
      {tab === "audience" && <Breakdown dims={["country", "city", "device", "browser", "os", "visitor", "hour"]} />}
      {tab === "pages" && <Pages />}
      {tab === "events" && <Events />}
      {tab === "funnel" && <Funnel />}
      {tab === "ads" && <Ads />}
    </>
  );

  async function Overview() {
    // Inside a channel the split by source says more than the split by channel.
    const mixDim: WebDim = seg.some((x) => x.dim === "channel") ? (seg.some((x) => x.dim === "source") ? "campaign" : "source") : "channel";
    const [cur, before, series, rt, channels, devices, pages, countries, campaigns, landings] = await Promise.all([
      webTotals(id, range, seg), webTotals(id, prev, seg), webDaily(id, range, seg), webRealtime(id),
      webBy(id, range, mixDim, 100, seg), webBy(id, range, "device", 100, seg), webPages(id, range, seg), webBy(id, range, "country", 10, seg),
      seg.length ? webBy(id, range, "campaign", 10, seg) : Promise.resolve([]), seg.length ? webBy(id, range, "landing", 10, seg) : Promise.resolve([]),
    ]);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Users" cur={cur.users} prev={before.users} href={sessionsHref()} spark={series.map((d) => d.users)} color="#12B76A" />
          <Stat label="Sessions" cur={cur.sessions} prev={before.sessions} href={sessionsHref()} spark={series.map((d) => d.sessions)} color="#0E9384" />
          <Stat label="New users" cur={cur.newUsers} prev={before.newUsers} href={sessionsHref("new")} color="#2ED3B7" />
          <Stat label="Bounce rate" cur={cur.bounceRate} prev={before.bounceRate} fmt="pct" invert href={sessionsHref("bounced")} color="#3B9EEB" />
          <Stat label="Page views" cur={cur.pageviews} prev={before.pageviews} href={qs(c.sp, { tab: "pages" })} spark={series.map((d) => d.pageviews)} color="#0E9384" />
          <Stat label="Avg. session" cur={cur.avgDuration} prev={before.avgDuration} fmt="dur" href={sessionsHref("engaged")} color="#2ED3B7" />
          <Stat label="Conversions" cur={cur.conversions} prev={before.conversions} href={sessionsHref("converted")} spark={series.map((d) => d.conversions)} color="#12B76A" />
          <Stat label="Conv. rate" cur={cur.convRate} prev={before.convRate} fmt="pct" href={sessionsHref("converted")} spark={series.map((d) => (d.sessions ? (d.conversions / d.sessions) * 100 : null))} color="#12B76A" />
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="card lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">Users, sessions and conversions</h2>
            <Chart option={lineOption(series.map((d) => d.day), [
              { name: "Users", data: series.map((d) => d.users), color: "#0E9384" },
              { name: "Sessions", data: series.map((d) => d.sessions), color: "#B8C4BD" },
              { name: "Conversions", data: series.map((d) => d.conversions), axis: 1, type: "bar", color: "#12B76A" },
            ], ["", ""])} />
          </div>
          <div className="card">
            <h2 className="text-[15px] font-semibold">Sessions by {DIM_LABEL[mixDim].toLowerCase()}</h2>
            <p className="mb-3 text-[13px] text-muted">Click one to analyse only that traffic.</p>
            <div className="grid gap-2.5">
              {channels.slice(0, 8).map((x, i) => (
                <div key={x.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-[13.5px]">
                  <Link className="truncate hover:underline" href={drillHref(mixDim, x.key)}>{x.key}</Link>
                  <span className="block h-2 overflow-hidden rounded-full bg-[#EEF1EC]"><i className="block h-full rounded-full" style={{ width: `${(x.sessions / Math.max(1, channels[0].sessions)) * 100}%`, background: MIX[i % MIX.length] }} /></span>
                  <Link className="whitespace-nowrap text-end font-semibold tabular-nums hover:underline" href={sessionsHref("all", { dim: mixDim, value: x.key })}>{x.sessions.toLocaleString("en-US")}<span className="font-normal text-muted"> · {x.convRate == null ? "—" : `${x.convRate.toFixed(1)}%`}</span></Link>
                </div>
              ))}
              {!channels.length && <p className="text-sm text-muted">No visits in this period.</p>}
            </div>
            {channels.length > 0 && <p className="mt-3 text-xs text-muted">sessions · conversion rate</p>}
          </div>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="card lg:col-span-2">
            <h2 className="mb-2 text-sm font-semibold">Top pages</h2>
            <DataTable search={false} limit={10} initialSort="views" cols={[{ key: "path", label: "Page", sub: "title", wrap: true, href: "hPage" }, { key: "views", label: "Views", fmt: "num" }, { key: "sessions", label: "Sessions", fmt: "num", href: "hSessions" }, { key: "avgTime", label: "Avg. sec", fmt: "num" }, { key: "avgScroll", label: "Avg. scroll", fmt: "pct" }, { key: "exitRate", label: "Exit rate", fmt: "pct" }]}
              rows={pages.map((p) => ({ path: p.path, title: p.title, views: p.views, sessions: p.sessions, avgTime: p.avgTime, avgScroll: p.avgScroll, exitRate: p.views ? (p.exits / p.views) * 100 : null, hPage: `/sites/${id}/heatmaps?path=${encodeURIComponent(p.path)}`, hSessions: sessionsHref("all", null, { path: p.path }) }))} />
          </div>
          <div className="card space-y-4">
            {!seg.length && (
              <div>
                <div className="mb-2 flex items-center justify-between"><h2 className="text-[15px] font-semibold">Being viewed now</h2><span className="pill bg-[#E3F7EC] text-good">{rt.active} {rt.active === 1 ? "person" : "people"}</span></div>
                {rt.pages.length ? (
                  <ul className="divide-y divide-line text-[13.5px]">
                    {rt.pages.slice(0, 5).map((p) => <li key={p.path} className="flex items-center gap-2 py-1.5"><i className="h-2 w-2 rounded-full bg-brand" /><span className="min-w-0 flex-1 truncate">{p.path}</span><b className="tabular-nums">{p.n}</b></li>)}
                  </ul>
                ) : <p className="text-[13px] text-muted">Nobody in the last 5 minutes.</p>}
              </div>
            )}
            <div>
              <h2 className="mb-1 text-[15px] font-semibold">Devices</h2>
              {(() => {
                const all = devices.reduce((n, x) => n + x.sessions, 0), top = devices[0];
                const col: Record<string, string> = { mobile: "#12B76A", desktop: "#0E9384", tablet: "#2ED3B7" };
                return <Chart height={190} option={donutTotalOption(devices.map((x) => ({ name: x.key, value: x.sessions, color: col[x.key] ?? "#A9B4AE" })), top && all ? `${Math.round((top.sessions / all) * 100)}%` : "—", top ? `on ${top.key === "mobile" ? "phones" : top.key}` : "")} />;
              })()}
            </div>
            <div>
              <h2 className="mb-2 text-[15px] font-semibold">Countries</h2>
              <Chart height={200} option={barOption(countries.map((x) => x.key), [{ name: "Sessions", data: countries.map((x) => x.sessions), color: "#0E9384" }], true)} />
            </div>
          </div>
        </div>
        {seg.length > 0 && (
          <div className="grid gap-4 lg:grid-cols-2">
            {([["campaign", campaigns], ["landing", landings]] as const).map(([dim, rows]) => (
              <div key={dim} className="card">
                <h2 className="mb-2 text-sm font-semibold">{dim === "campaign" ? "Campaigns in this traffic" : "Where they landed"}</h2>
                <DataTable search={false} initialSort="sessions" cols={[{ key: "key", label: DIM_LABEL[dim], wrap: true, href: "hKey" }, { key: "sessions", label: "Sessions", fmt: "num", href: "hAll" }, { key: "engaged", label: "Engaged", fmt: "num", href: "hEngaged" }, { key: "bounceRate", label: "Bounce", fmt: "pct", href: "hBounced" }, { key: "conversions", label: "Conv.", fmt: "num", href: "hConverted" }]}
                  rows={rows.map((r) => ({ ...row(r), ...rowLinks(dim, r.key) }))} />
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  async function Breakdown({ dims }: { dims: WebDim[] }) {
    const dim = (dims.includes(c.one("dim") as WebDim) ? c.one("dim") : dims[0]) as WebDim;
    const rows = await webBy(id, range, dim, 500, seg);
    return (
      <div className="card">
        <div className="mb-3 flex flex-wrap gap-1">
          {dims.map((d) => <Link key={d} href={qs(c.sp, { dim: d })} className={`pill ${d === dim ? "bg-ink text-white" : "bg-bg text-muted"}`}>{DIM_LABEL[d]}</Link>)}
        </div>
        {rows.length > 1 && <Chart height={220} option={barOption(rows.slice(0, 15).map((r) => r.key), [{ name: "Sessions", data: rows.slice(0, 15).map((r) => r.sessions), color: "#0E9384" }, { name: "Conversions", data: rows.slice(0, 15).map((r) => r.conversions), color: "#12B76A" }])} />}
        <DataTable csvName={`web-${dim}`} initialSort="sessions" cols={[{ key: "key", label: DIM_LABEL[dim], wrap: true, href: "hKey" }, ...WEB_COLS]} rows={rows.map((r) => ({ ...row(r), ...rowLinks(dim, r.key) }))} />
      </div>
    );
  }

  async function Pages() {
    const pages = await webPages(id, range, seg);
    return (
      <div className="card">
        <DataTable csvName="web-pages" initialSort="views"
          cols={[{ key: "path", label: "Page", sub: "title", wrap: true, href: "href" }, { key: "views", label: "Views", fmt: "num" }, { key: "sessions", label: "Sessions", fmt: "num", href: "hSessions" }, { key: "avgTime", label: "Avg. time (s)", fmt: "num" }, { key: "avgScroll", label: "Avg. scroll", fmt: "pct" }, { key: "entrances", label: "Entrances", fmt: "num", href: "hEntered" }, { key: "exits", label: "Exits", fmt: "num" }, { key: "exitRate", label: "Exit rate", fmt: "pct" }]}
          rows={pages.map((p) => ({ ...p, href: `/sites/${id}/heatmaps?path=${encodeURIComponent(p.path)}`, exitRate: p.views ? (p.exits / p.views) * 100 : null, hSessions: sessionsHref("all", null, { path: p.path }), hEntered: drillHref("landing", p.path) }))} />
        <p className="mt-2 text-xs text-muted">Click a page for its heatmap, its sessions for the visits that viewed it, its entrances to analyse the traffic that landed on it.</p>
      </div>
    );
  }

  async function Events() {
    const rows = await webEvents(id, range, seg);
    return (
      <div className="card">
        <DataTable csvName="web-events" initialSort="n" cols={[{ key: "type", label: "Event", href: "h" }, { key: "name", label: "Name", href: "h" }, { key: "n", label: "Count", fmt: "num", href: "h" }, { key: "sessions", label: "Sessions", fmt: "num", href: "h" }]}
          rows={rows.map((r) => ({ type: r.type.replace(/_/g, " "), name: r.name || "—", n: r.n, sessions: r.sessions, h: sessionsHref("all", null, { type: r.type, name: r.name }) }))} />
        <p className="mt-2 text-xs text-muted">Click an event to see the sessions that did it and what else they did.</p>
      </div>
    );
  }

  async function Funnel() {
    const def = [site!.goals.find((g) => g.kind === "path")?.match].filter(Boolean) as string[];
    const steps = (c.one("steps") || ["/", ...def].join(",")).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8);
    const rows = await webFunnel(id, range, steps, seg);
    return (
      <div className="card space-y-4">
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="tab" value="funnel" /><input type="hidden" name="days" value={c.one("days")} />{segQ && <input type="hidden" name="seg" value={segQ} />}
          <div className="min-w-80 flex-1"><label className="label">Steps — page paths in order, comma separated (each matches as a prefix)</label><input className="input" name="steps" defaultValue={steps.join(", ")} /></div>
          <button className="btn">Update</button>
        </form>
        <Chart height={260} option={barOption(rows.map((r) => r.step), [{ name: "Sessions", data: rows.map((r) => r.sessions), color: "#12B76A" }])} />
        <DataTable search={false} cols={[{ key: "step", label: "Step" }, { key: "sessions", label: "Sessions", fmt: "num" }, { key: "rate", label: "Of step 1", fmt: "pct" }, { key: "drop", label: "Drop-off", fmt: "pct" }]} rows={rows} />
        {seg.length > 0 && <p className="text-xs text-muted">Only sessions in the segment above.</p>}
      </div>
    );
  }

  async function Ads() {
    const rows = await webAdsJoin(id, site!.companyId, range, c.client.reportingCurrency);
    return (
      <div className="card">
        <p className="mb-3 text-sm text-muted">Visits tagged with <code>utm_campaign</code> matched to the ad campaign of the same name (or id) in {site!.company.name}&apos;s ad accounts. Spend is from the ad platforms, behaviour from the site — so this is your real cost per engaged visit and per site conversion.</p>
        <DataTable currency={c.client.reportingCurrency} csvName="ads-to-site" initialSort="sessions"
          cols={[{ key: "utm", label: "utm_campaign", sub: "platform", wrap: true, href: "href" }, { key: "spend", label: "Ad spend", fmt: "money" }, { key: "adClicks", label: "Ad clicks", fmt: "num" }, { key: "sessions", label: "Sessions", fmt: "num" }, { key: "clickToSession", label: "Click → visit", fmt: "pct" }, { key: "bounceRate", label: "Bounce", fmt: "pct" }, { key: "avgDuration", label: "Avg. sec", fmt: "num" }, { key: "conversions", label: "Site conv.", fmt: "num" }, { key: "costPerSession", label: "Cost / visit", fmt: "money2" }, { key: "costPerConversion", label: "Cost / site conv.", fmt: "money2" }]}
          rows={rows.map((r) => ({ ...r, platform: r.platform ? PLATFORM_META[r.platform].label : "not matched to a campaign", href: r.campaignId ? `/campaigns/${r.campaignId}` : undefined }))} />
      </div>
    );
  }
}

function row(r: { key: string } & WebTotals) {
  return { key: r.key, users: r.users, sessions: r.sessions, engaged: r.engaged, bounceRate: r.bounceRate, pagesPerSession: r.pagesPerSession, avgDuration: r.avgDuration, conversions: r.conversions, convRate: r.convRate };
}

const MIX = ["#12B76A", "#0E9384", "#2ED3B7", "#3B9EEB", "#8ACB1F", "#F3B547", "#F0705A", "#55625B"];

function Stat({ label, cur, prev, fmt = "num", invert = false, href, spark, color }: { label: string; cur: number | null; prev: number | null; fmt?: "num" | "pct" | "dur"; invert?: boolean; href: string; spark?: (number | null)[]; color?: string }) {
  const d = delta(cur, prev);
  const good = d == null ? null : invert ? d < 0 : d > 0;
  const v = cur == null ? "—" : fmt === "pct" ? `${cur.toFixed(1)}%` : fmt === "dur" ? fmtDur(cur) : cur.toLocaleString("en-US");
  return (
    <Link href={href} title="See the sessions behind this number" className="block rounded-[14px] transition hover:ring-2 hover:ring-brand/30">
      <StatCard label={label} value={v} pill={d == null ? undefined : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(Math.abs(d) < 10 ? 1 : 0)}%`} tone={good == null ? "flat" : good ? "good" : "bad"} spark={spark ?? [null, null]} color={color} />
    </Link>
  );
}
