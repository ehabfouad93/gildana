import Link from "next/link";
import { siteLabel } from "@/lib/site-origin";
import { notFound } from "next/navigation";
import { Filters } from "@/components/filters";
import { SiteNav } from "@/components/site-nav";
import { DataTable } from "@/components/table";
import { pageContext, qs, type SP } from "@/lib/page";
import { canUse, visibleCompanies } from "@/lib/tenancy";
import { SESSION_FILTERS, WEB_DIM_LABEL as DIM_LABEL, actionLabel, parseAction, parseSegment, segmentParam, siteForClient, webSessions, type SessionFilter } from "@/lib/web";
import { customersOfVisitors } from "@/modules/customers/service";

export const metadata = { title: "Sessions" };


/**
 * Every visit behind a number in the reports — filtered by a segment (channel,
 * source, campaign…), by what kind of session it was (engaged, converted…) and
 * by something the visitor did (viewed a page, clicked, submitted a form).
 * Each row opens the visit's full journey (and replay, when recorded).
 */
export default async function Sessions({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const { id } = await params;
  const c = await pageContext(searchParams, "sites");
  const site = await siteForClient(c.client.id, id, visibleCompanies(c.viewer));
  if (!site) notFound();
  const f = (c.one("f") in SESSION_FILTERS ? c.one("f") : "all") as SessionFilter;
  const seg = parseSegment(c.one("seg"));
  const action = parseAction(c.one("do"));
  const { total, rows } = await webSessions(id, c.range, { seg, filter: f, action });
  const people = canUse(c.viewer, "customers") ? await customersOfVisitors({ id, companyId: site.companyId, clientId: site.company.clientId }, rows.map((s) => s.visitorId)) : new Map<string, string>();
  const back = new URLSearchParams({ tab: "overview", from: c.range.from, to: c.range.to, ...(seg.length ? { seg: segmentParam(seg)! } : {}) });

  return (
    <>
      <SiteNav id={id} active="/recordings" name={site.name} domain={siteLabel(site)} />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">{Object.entries(SESSION_FILTERS).map(([k, l]) => <Link key={k} href={qs(c.sp, { f: k === "all" ? undefined : k })} className={`pill !px-3 !py-1.5 ${k === f ? "bg-accent text-white" : "bg-panel text-muted"}`}>{l}</Link>)}</div>
        <Filters t={c.t} companies={[]} range={c.range} days={c.one("days")} showPlatform={false} extra={{ ...(f !== "all" ? { f } : {}), ...(c.one("seg") ? { seg: c.one("seg") } : {}), ...(c.one("do") ? { do: c.one("do") } : {}) }} />
      </div>
      {(seg.length > 0 || action) && (
        <div className="card mb-4 flex flex-wrap items-center gap-2 !py-3 text-sm">
          <span className="text-muted">Sessions where</span>
          {seg.map((x) => (
            <Link key={x.dim} href={qs(c.sp, { seg: segmentParam(seg.filter((y) => y.dim !== x.dim)) })} title="Remove this condition" className="pill bg-accent/10 text-ink hover:bg-accent/20">
              {DIM_LABEL[x.dim]} = <b className="ms-1">{x.value}</b><span className="ms-1.5 text-muted">✕</span>
            </Link>
          ))}
          {action && (
            <Link href={qs(c.sp, { do: undefined })} title="Remove this condition" className="pill bg-accent/10 text-ink hover:bg-accent/20">
              {actionLabel(action)}<span className="ms-1.5 text-muted">✕</span>
            </Link>
          )}
          <Link href={`/sites/${id}/analytics?${back}`} className="btn-ghost ms-auto !py-1 text-xs">← Analysis of this traffic</Link>
        </div>
      )}
      {!site.replay && <div className="card mb-4 text-sm text-muted">Session replay is off for this site — every session still has its full journey (pages, clicks, scroll). Turn replay on in <Link className="text-accent underline" href={`/sites/${id}`}>Setup</Link>.</div>}
      <div className="card">
        <p className="mb-2 text-sm text-muted">{total.toLocaleString()} sessions{total > rows.length ? ` · newest ${rows.length.toLocaleString()} shown` : ""}. Open one to see every page, click and form step in order.</p>
        <DataTable csvName="sessions" initialSort="started" limit={100}
          cols={[{ key: "started", label: "Started (UTC)", href: "href" }, { key: "channel", label: "Channel", sub: "source" }, { key: "landing", label: "Landing", wrap: true }, { key: "pages", label: "Pages", fmt: "num" }, { key: "duration", label: "Seconds", fmt: "num" }, { key: "scroll", label: "Max scroll", fmt: "pct" }, { key: "device", label: "Device", sub: "browser" }, { key: "country", label: "Country" }, { key: "person", label: "Customer", href: "hPerson" }, { key: "flags", label: "" }]}
          rows={rows.map((s) => {
            const cust = people.get(s.visitorId);
            return {
              started: s.startedAt.toISOString().replace("T", " ").slice(0, 16), href: `/sites/${id}/recordings/${encodeURIComponent(s.id.slice(id.length + 1))}`,
              channel: s.channel, source: [s.utmSource || s.refHost, s.utmCampaign].filter(Boolean).join(" · "), landing: s.landingPath, pages: s.pageviews, duration: s.durationSec, scroll: s.maxScroll,
              device: s.device, browser: `${s.browser} · ${s.os}`, country: s.country || "—",
              person: cust ? "Profile →" : s.isNew ? "new visitor" : "returning", hPerson: cust ? `/customers/${cust}` : undefined,
              flags: [s.hasReplay ? "▶ replay" : "", s.converted ? "✓ converted" : ""].filter(Boolean).join("  "),
            };
          })} />
      </div>
    </>
  );
}
