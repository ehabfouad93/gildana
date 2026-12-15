import { notFound } from "next/navigation";
import { siteLabel } from "@/lib/site-origin";
import { ReplayPlayer } from "@/components/replay-player";
import { SiteNav } from "@/components/site-nav";
import Link from "next/link";
import { db } from "@/lib/db";
import { sessionJourney } from "@/lib/events/store";
import { canUse, requireModule, visibleCompanies } from "@/lib/tenancy";
import { siteForClient } from "@/lib/web";
import { customerOfVisitor } from "@/modules/customers/service";

export const metadata = { title: "Session" };

export default async function SessionView({ params }: { params: Promise<{ id: string; sid: string }> }) {
  const { id, sid } = await params;
  const v = await requireModule("sites");
  const site = await siteForClient(v.clientId, id, visibleCompanies(v));
  if (!site) notFound();
  const s = await db.trackSession.findUnique({ where: { id: `${id}:${decodeURIComponent(sid)}` } });
  if (!s) notFound();
  const [j, customerId] = await Promise.all([
    sessionJourney(id, s.id),
    canUse(v, "customers") ? customerOfVisitor({ id, companyId: site.companyId, clientId: site.company.clientId }, s.visitorId) : Promise.resolve(null),
  ]);
  const timeline = [
    ...j.views.map((p) => ({ ts: p.ts, kind: "page", text: `${p.path}`, detail: `${p.activeSec}s active · scrolled ${p.scrollPct}%` })),
    ...j.events.map((e) => ({ ts: e.ts, kind: e.type, text: e.text || e.name || e.selector, detail: e.selector && e.text ? e.selector : "" })),
  ].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  const count = (types: string[]) => j.events.filter((e) => types.includes(e.type)).length;
  const did = [
    [`${j.views.length} page${j.views.length === 1 ? "" : "s"}`, true], [`${count(["click"])} clicks`, count(["click"]) > 0], [`${count(["rage_click", "dead_click"])} frustrated clicks`, count(["rage_click", "dead_click"]) > 0],
    [`${count(["form_start"])} forms started`, count(["form_start"]) > 0], [`${count(["form_submit"])} forms sent`, count(["form_submit"]) > 0], [`${count(["conversion"])} conversions`, count(["conversion"]) > 0],
  ].filter(([, show]) => show).map(([t]) => t as string);
  const color: Record<string, string> = { page: "bg-blue-100 text-blue-800", click: "bg-slate-100", rage_click: "bg-red-100 text-bad", dead_click: "bg-amber-100 text-amber-800", form_submit: "bg-green-100 text-good", conversion: "bg-green-100 text-good" };

  const journeyList = (
    <ol className="space-y-1.5 text-sm">
              {timeline.map((x, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-14 shrink-0 text-xs tabular-nums text-muted">+{Math.round((x.ts.getTime() - s.startedAt.getTime()) / 1000)}s</span>
                  <span className={`pill shrink-0 ${color[x.kind] ?? "bg-slate-100"}`}>{x.kind.replace(/_/g, " ")}</span>
                  <span className="min-w-0"><span className="break-words">{x.text}</span>{x.detail && <span className="block truncate text-xs text-muted">{x.detail}</span>}</span>
                </li>
              ))}
            </ol>
  );
  const journeyCard = <div className="card"><h2 className="mb-2 text-sm font-semibold">Journey</h2>{journeyList}</div>;

  return (
    <>
      <SiteNav id={id} active="/recordings" name={site.name} domain={siteLabel(site)} />
      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <div className={s.hasReplay ? "card" : "card self-start"}>
          {s.hasReplay ? <ReplayPlayer url={`/api/sites/${id}/replay/${encodeURIComponent(decodeURIComponent(sid))}`} /> : <><p className="mb-3 text-xs text-muted">No replay was recorded for this session — here is everything the visitor did, in order.</p>{journeyList}</>}
        </div>
        <div className="space-y-4">
          <div className="card text-sm">
            <div className="grid grid-cols-2 gap-y-1">
              <span className="text-muted">Started</span><span>{s.startedAt.toISOString().replace("T", " ").slice(0, 19)} UTC</span>
              <span className="text-muted">Duration</span><span>{s.durationSec}s · {s.pageviews} pages</span>
              <span className="text-muted">Channel</span><span>{s.channel}</span>
              <span className="text-muted">Source</span><span>{[s.utmSource, s.utmMedium, s.utmCampaign].filter(Boolean).join(" / ") || s.refHost || "direct"}</span>
              <span className="text-muted">Device</span><span>{s.device} · {s.browser} · {s.os}</span>
              <span className="text-muted">Location</span><span>{[s.city, s.country].filter(Boolean).join(", ") || "—"}</span>
              <span className="text-muted">Visitor</span><span>{s.isNew ? "New" : "Returning"}</span>
              <span className="text-muted">Converted</span><span>{s.converted ? "Yes" : "No"}</span>
              <span className="text-muted">Who</span><span>{customerId ? <Link className="text-accent hover:underline" href={`/customers/${customerId}`}>Customer profile →</Link> : "Not identified yet"}</span>
            </div>
            <p className="mt-2 border-t border-line pt-2 text-xs text-muted">What they did: {did.join(" · ")}</p>
          </div>
          {s.hasReplay && journeyCard}
        </div>
      </div>
    </>
  );
}
