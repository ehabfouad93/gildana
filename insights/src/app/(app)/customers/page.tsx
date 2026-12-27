import Link from "next/link";
import { resolveNowAction } from "@/app/actions/customers";
import { ScoreBar, StagePill, when } from "@/components/customer-bits";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { StatCard } from "@/components/bits";
import { db } from "@/lib/db";
import { canEdit, canFeature, requireModule } from "@/lib/tenancy";
import { STAGES, STAGE_LABEL } from "@/modules/customers/profile";
import { countCustomers, listCustomers } from "@/modules/customers/query";

export const metadata = { title: "Customers" };

type SP = Record<string, string | undefined>;

/** Everyone the workspace knows: ad leads, website visitors who identified themselves, CRM contacts — one profile per person. */
export default async function Customers({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const v = await requireModule("customers");
  const a = { clientId: v.clientId, companyIds: v.access ? v.companyIds : null, pii: canFeature(v, "customers.pii") };
  const [counts, page, projects, unresolved] = await Promise.all([
    countCustomers(a),
    listCustomers(a, { q: sp.q, stage: sp.stage, project: sp.project, minIntent: Number(sp.intent) || undefined, sort: (sp.sort as "intent" | "value" | "purchase") || "recent", cursor: sp.cursor, limit: 50 }),
    db.project.findMany({ where: { clientId: v.clientId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.lead.count({ where: { customerId: null, account: { connection: { clientId: v.clientId } } } }),
  ]);
  const pname = new Map(projects.map((p) => [p.id, p.name]));
  const link = (patch: SP) => {
    const u = new URLSearchParams();
    for (const [k, x] of Object.entries({ ...sp, cursor: undefined, deleted: undefined, ...patch })) if (x) u.set(k, x);
    const s = u.toString();
    return s ? `/customers?${s}` : "/customers";
  };

  // Customers now in each stage and beyond it — "Qualified" counts everyone who got at least that far.
  const ORDER = ["lead", "qualified", "meeting_booked", "meeting_attended", "reservation", "purchase", "owner"];
  const atLeast = (st: string) => ORDER.slice(ORDER.indexOf(st)).reduce((n, x) => n + (counts.byStage[x as keyof typeof counts.byStage] ?? 0), 0);
  const new7 = await db.customer.count({ where: { clientId: v.clientId, ...(v.access ? { companyId: { in: v.companyIds } } : {}), firstSeenAt: { gte: new Date(Date.now() - 7 * 86_400_000) } } });
  const cards: [string, number, string?][] = [
    ["People", counts.total, new7 ? `+${new7.toLocaleString("en-US")} this week` : undefined],
    ["Leads", atLeast("lead")], ["Qualified", atLeast("qualified")], ["Had a meeting", atLeast("meeting_attended")],
    ["Reserved", atLeast("reservation")], ["Bought", atLeast("purchase")],
  ];
  const initials = (n: string | null) => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  const AV = ["bg-[#D7F7C2]", "bg-[#D6EEFA]", "bg-[#FCE6C8]", "bg-[#E6E1FA]", "bg-[#DDF3E8]", "bg-[#FBDDD7]"];
  const SOURCE = (x: string) => x.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

  return (
    <>
      <PageHeader title="Customers" sub={`${counts.total.toLocaleString("en-US")} people across ads, website and CRM, joined only on CRM ID, phone, email or account. Never on IP or behaviour.`}>
        {canFeature(v, "customers.review") && counts.pendingReviews > 0 && <Link className="btn-ghost" href="/customers/review">To review <span className="pill bg-[#FDF2DC] text-[#9A6A0C]">{counts.pendingReviews}</span></Link>}
        {unresolved > 0 && canEdit(v) && <form action={resolveNowAction}><button className="btn-ghost">Process now</button></form>}
        {canEdit(v) && <Link className="btn" href="/customers/import">+ Import</Link>}
      </PageHeader>
      <CustomersNav active="/customers" />

      {sp.deleted && <div className="card mb-4 border-emerald-200 text-sm">The profile was deleted.</div>}
      {unresolved > 0 && <p className="mb-3 text-[13px] text-muted">● {unresolved.toLocaleString("en-US")} synced ad leads are still being turned into profiles in the background.</p>}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {cards.map(([label, n, sub], i) => (
          <StatCard key={label} label={label} value={n.toLocaleString("en-US")} pill={i === 0 ? undefined : counts.total ? `${Math.round((n / Math.max(1, counts.total)) * 100)}%` : undefined} tone="flat"
            sub={sub ?? (i ? "got this far" : undefined)} />
        ))}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="seg flex-wrap">
          <Link href={link({ stage: undefined })} className={!sp.stage ? "on" : ""}>All {counts.total.toLocaleString("en-US")}</Link>
          {STAGES.filter((s) => counts.byStage[s]).map((s) => (
            <Link key={s} href={link({ stage: s })} className={sp.stage === s ? "on" : ""}>{STAGE_LABEL[s]} {counts.byStage[s].toLocaleString("en-US")}</Link>
          ))}
        </div>
      </div>
      <form className="mb-4 flex flex-wrap items-center gap-2 text-sm" action="/customers">
        {sp.stage && <input type="hidden" name="stage" value={sp.stage} />}
        <select className="chip" name="sort" defaultValue={sp.sort ?? "recent"} aria-label="Sort"><option value="recent">Sort: last seen</option><option value="intent">Sort: purchase intent</option><option value="value">Sort: value</option><option value="purchase">Sort: most likely to buy (model)</option></select>
        <select className="chip" name="project" defaultValue={sp.project ?? ""} aria-label="Project"><option value="">Project: any</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select className="chip" name="intent" defaultValue={sp.intent ?? ""} aria-label="Intent"><option value="">Intent: any</option><option value="40">Intent: medium or more</option><option value="70">Intent: high</option></select>
        <input className="input !w-72 !rounded-full !py-[7px]" name="q" defaultValue={sp.q} placeholder="⌕  Name, or an exact phone / email" aria-label="Search" />
        <button className="btn !rounded-full">Filter</button>
      </form>

      <div className="card overflow-x-auto !px-5">
        <table className="tbl min-w-[900px]">
          <thead><tr><th>Person</th><th>Stage</th><th>Intent</th><th>Interested in</th><th>Came from</th><th className="num">Value</th><th>Last seen</th></tr></thead>
          <tbody>
            {page.items.map((c, i) => {
              const segs = Math.round(c.scores.intent / 20);
              return (
                <tr key={c.id}>
                  <td>
                    <Link href={`/customers/${c.id}`} className="flex items-center gap-3 hover:underline">
                      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-[12.5px] font-bold text-forest ${AV[i % AV.length]}`}>{initials(c.name)}</span>
                      <span className="min-w-0"><b className="block truncate font-semibold">{c.name || "Unnamed"}</b><small className="block truncate text-xs text-muted">{c.phone || c.email || c.city || ""}</small></span>
                    </Link>
                  </td>
                  <td><StagePill stage={c.stage} /></td>
                  <td><span className="flex gap-1" title={`Purchase intent ${c.scores.intent}/100`}>{Array.from({ length: 5 }, (_, k) => <i key={k} className={`block h-1.5 w-5 rounded-full ${k < segs ? "bg-[#12B76A]" : "bg-[#E4E8E2]"}`} />)}</span></td>
                  <td className="!whitespace-normal text-[13px]">{c.projectIds.map((p) => pname.get(p)).filter(Boolean).join(", ") || <span className="text-muted">—</span>}</td>
                  <td className="text-[13px]">{c.sources.map(SOURCE).join(" → ") || <span className="text-muted">—</span>}</td>
                  <td className="num"><ScoreBar value={c.scores.value} /></td>
                  <td className="text-[13px] text-muted">{when(c.lastSeenAt)}</td>
                </tr>
              );
            })}
            {!page.items.length && <tr><td colSpan={7} className="!whitespace-normal text-muted">No customers match. Profiles are created from synced ad leads, website visitors who send a form (tracking tag with <code>data-identify=&quot;1&quot;</code> or <code>gildana(&quot;identify&quot;, …)</code>) and CRM / API records.</td></tr>}
          </tbody>
        </table>
        <div className="mt-3 flex items-center justify-between gap-2 text-[13px] text-muted">
          <span>Showing {page.items.length} {sp.stage ? `in ${STAGE_LABEL[sp.stage as keyof typeof STAGE_LABEL] ?? sp.stage}` : `of ${counts.total.toLocaleString("en-US")}`}</span>
          <span className="flex items-center gap-3">
            <a className="hover:text-ink" href="/api/v1/docs" target="_blank" rel="noreferrer">API</a>
            {page.nextCursor && <Link className="btn-ghost" href={link({ cursor: page.nextCursor })}>Next 50 →</Link>}
          </span>
        </div>
      </div>
    </>
  );
}
