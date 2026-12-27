import Link from "next/link";
import { Children, Suspense, cache, cloneElement, isValidElement } from "react";
import { exitWorkspaceAction } from "@/app/actions/admin";
import { logoutAction, setLangAction } from "@/app/actions/auth";
import { db } from "@/lib/db";
import { addDays, previousRange, ymd } from "@/lib/dates";
import { convert, fxTable } from "@/lib/fx";
import { delta } from "@/lib/metrics";
import { totals } from "@/lib/queries";
import { getDict, getLang } from "@/lib/i18n";
import type { ModuleKey } from "@/lib/modules";
import { PLATFORM_META } from "@/lib/platforms";
import { ROLE_LABEL, accessWhere, canFeature, canManageTeam, canUse, getViewer, type Viewer } from "@/lib/tenancy";
import { Brand } from "./brand";
import { Filters } from "./filters";
import { LiveBadge } from "./live-badge";
import { Icon, type IconName } from "./icons";

import { ClickFeedback } from "./click-feedback";
import { MobileNav } from "./mobile-nav";
import { ChipLink, IconLink, NavLink } from "./nav-link";

type Dict = Awaited<ReturnType<typeof getDict>>;

/** One viewer lookup per request, shared by the shell and the page header. */
const viewer = cache(getViewer);

/** The sidebar's groups, in the order of the design. Each row shows only if the user was given that section. */
const GROUPS: { label: (t: Dict) => string; items: { key: ModuleKey; path: string; icon: IconName; label: (t: Dict) => string }[] }[] = [
  { label: (t) => (t.overview === "Overview" ? "Analyse" : "التحليل"), items: [
    { key: "overview", path: "/overview", icon: "overview", label: (t) => t.overview },
    { key: "performance", path: "/performance", icon: "performance", label: (t) => t.performance },
    { key: "campaigns", path: "/campaigns", icon: "campaigns", label: (t) => t.campaigns },
    { key: "creatives", path: "/creatives", icon: "creatives", label: () => "Creatives" },
    { key: "spend", path: "/spend", icon: "spend", label: (t) => t.spend },
  ] },
  { label: (t) => (t.overview === "Overview" ? "Customers" : "العملاء"), items: [
    { key: "audiences", path: "/audiences", icon: "audiences", label: (t) => t.audiences },
    { key: "customers", path: "/customers", icon: "customers", label: () => "Customers" },
    { key: "revenue", path: "/revenue", icon: "revenue", label: () => "Revenue" },
  ] },
];
const CHANNELS: { key: ModuleKey; path: string; dot: string; label: (t: Dict) => string }[] = [
  { key: "google", path: "/google", dot: "#0E9384", label: () => "Google" },
  { key: "programmatic", path: "/programmatic", dot: "#F3B547", label: () => "Programmatic" },
  { key: "sites", path: "/sites", dot: "#3B9EEB", label: (t) => t.sites },
];

function ago(d: Date | null): string {
  if (!d) return "not yet";
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** What the sidebar shows about the open workspace: its accounts, their sync, and today's to-do. */
async function workspaceSignals(v: Viewer, clientId: string) {
  const accounts = await db.adAccount.findMany({
    where: { connection: { clientId }, enabled: true, ...accessWhere(v.access) },
    select: { id: true, platform: true, lastSyncAt: true, syncError: true, connection: { select: { status: true } } },
  });
  const ids = accounts.map((a) => a.id);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const [open, done] = canUse(v, "actions") && ids.length
    ? await Promise.all([
      db.action.count({ where: { clientId, accountId: { in: ids }, status: "proposed" } }),
      db.action.count({ where: { clientId, accountId: { in: ids }, status: { not: "proposed" }, decidedAt: { gte: today } } }),
    ])
    : [0, 0];
  const broken = accounts.filter((a) => a.syncError || a.connection.status !== "active").length;
  const last = accounts.reduce<Date | null>((m, a) => (a.lastSyncAt && (!m || a.lastSyncAt > m) ? a.lastSyncAt : m), null);
  const platforms = [...new Set(accounts.map((a) => a.platform))];
  const rows = await rowSignals(v, clientId, ids).catch(() => ({} as RowSignals));
  return { count: accounts.length, broken, last, platforms, open, done, rows };
}

type RowSignals = { perf?: number | null; campaigns?: number; audiences?: number; newCustomers?: number; pacing?: { share: number; ahead: boolean } };

/**
 * The small signals on the right of the sidebar rows (design: "+16%", "42",
 * "● +38 new", a pacing bar). Each one only when the user has that section.
 */
async function rowSignals(v: Viewer, clientId: string, ids: string[]): Promise<RowSignals> {
  if (!ids.length) return {};
  const client = await db.client.findUnique({ where: { id: clientId }, select: { reportingCurrency: true } });
  const scope = { accountIds: ids, currency: client?.reportingCurrency ?? "USD" };
  const today = ymd(new Date());
  const last30 = { from: addDays(today, -29), to: today };
  const week = new Date(Date.now() - 7 * 86_400_000);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [perf, campaigns, audiences, newCustomers, pacing] = await Promise.all([
    canUse(v, "performance") ? Promise.all([totals(scope, last30), totals(scope, previousRange(last30))]).then(([a, b]) => {
      const lead = a.leads > 0;
      return delta(lead ? a.leads : a.conversions, lead ? b.leads : b.conversions);
    }) : undefined,
    canUse(v, "campaigns") ? db.campaign.count({ where: { accountId: { in: ids }, status: "ACTIVE" } }) : undefined,
    canUse(v, "audiences") ? db.audience.count({ where: { clientId, status: "active" } }) : undefined,
    canUse(v, "customers") && !v.access ? db.customer.count({ where: { clientId, firstSeenAt: { gte: week } } }) : undefined,
    canUse(v, "spend") ? (async () => {
      const budgets = await db.budget.findMany({ where: { company: { clientId }, month: new Date(`${monthStart}T00:00:00Z`) }, select: { amount: true, currency: true, platform: true } });
      if (!budgets.length) return undefined;
      const fx = await fxTable();
      const overall = budgets.filter((b) => b.platform == null);
      const use = overall.length ? overall : budgets;
      const budget = use.reduce((x, b) => x + convert(Number(b.amount), b.currency, scope.currency, fx), 0);
      if (budget <= 0) return undefined;
      const spent = (await totals(scope, { from: monthStart, to: today })).spend;
      const dim = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 0)).getUTCDate();
      const share = spent / budget;
      return { share, ahead: share > (+today.slice(8, 10) / dim) * 1.1 };
    })() : undefined,
  ]);
  return { perf, campaigns, audiences, newCustomers, pacing };
}

const Count = ({ n }: { n: number }) => <span className="rounded-full bg-bg px-1.5 text-[11px] font-semibold tabular-nums text-muted">{n}</span>;
const Dot = ({ color, children }: { color: string; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5 text-[11px] text-muted"><i className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{children}</span>
);

/** What goes on the right of one sidebar row. */
function rowRight(key: ModuleKey, r: RowSignals | undefined): React.ReactNode {
  if (!r) return undefined;
  switch (key) {
    case "performance":
      return r.perf == null || Math.abs(r.perf) < 0.5 ? undefined
        : <span className={`rounded-full px-1.5 text-[11px] font-bold tabular-nums ${r.perf > 0 ? "bg-[#E3F7EC] text-good" : "bg-[#FDECE8] text-[#B4432F]"}`} title="Results, last 30 days vs the 30 before">{r.perf > 0 ? "+" : "−"}{Math.round(Math.abs(r.perf))}%</span>;
    case "campaigns": return r.campaigns ? <Count n={r.campaigns} /> : undefined;
    case "audiences": return r.audiences ? <Count n={r.audiences} /> : undefined;
    case "customers": return r.newCustomers ? <Dot color="#3B9EEB">+{r.newCustomers} new</Dot> : undefined;
    case "spend":
      return r.pacing ? (
        <span className="block h-[5px] w-16 overflow-hidden rounded-full bg-[#EEF1EC]" title={`${Math.round(r.pacing.share * 100)}% of this month's budget spent`}>
          <i className="block h-full rounded-full" style={{ width: `${Math.min(100, r.pacing.share * 100)}%`, background: r.pacing.ahead ? "#F3B547" : "#12B76A" }} />
        </span>
      ) : undefined;
    default: return undefined;
  }
}

/** The Today card: how much of today's list is done, and a way in. */
function TodayCard({ open, done, ar }: { open: number; done: number; ar: boolean }) {
  const total = open + done;
  const share = total ? done / total : 1;
  const C = 2 * Math.PI * 15;
  return (
    <Link href="/actions" className="flex items-center gap-3 rounded-2xl bg-forest px-3 py-2 text-white transition hover:opacity-95">
      <span className="relative h-10 w-10 shrink-0">
        <svg viewBox="0 0 36 36" width="40" height="40" aria-hidden="true">
          <circle cx="18" cy="18" r="15" fill="none" stroke="rgba(255,255,255,.14)" strokeWidth="4" />
          <circle cx="18" cy="18" r="15" fill="none" stroke="#12B76A" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(C * share).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 18 18)" />
        </svg>
        <b className="absolute inset-0 grid place-items-center text-[11px]">{total ? `${done}/${total}` : "✓"}</b>
      </span>
      <span className="min-w-0">
        <b className="block text-sm">{ar ? "اليوم" : "Today"}</b>
        <small className="block truncate text-[11.5px] text-forest-ink">{ar ? (open ? `${open} للمراجعة` : "لا شيء الآن") : open ? `${open} ${open === 1 ? "thing" : "things"} left · ~${Math.max(5, open * 4)} min` : "All clear for now"}</small>
      </span>
      <span className="ms-auto grid h-7 w-7 shrink-0 place-items-center rounded-full bg-lime font-bold text-forest rtl:rotate-180">→</span>
    </Link>
  );
}

const Group = ({ children }: { children: React.ReactNode }) => (
  <div className="px-2 pb-0.5 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[#9AA49E]">{children}</div>
);

export async function Shell({ children }: { children: React.ReactNode }) {
  const v = await viewer();
  const t = await getDict();
  const lang = await getLang();
  const ar = lang === "ar";
  // Requests nobody has picked up yet: the badge on Admin → Join requests.
  const newJoins = v?.isAdmin ? await db.joinRequest.count({ where: { status: "new" } }) : 0;
  const client = v?.clientId ? await db.client.findUnique({ where: { id: v.clientId }, select: { name: true, onboardedAt: true, logoUrl: true } }) : null;
  const sig = v && v.clientId && client ? await workspaceSignals(v, v.clientId) : null;
  const ai = v ? canFeature(v, "general.ai_chat") : false;
  const can = (k: ModuleKey) => !v || canUse(v, k);
  const channels = CHANNELS.filter((c) => can(c.key));
  const setup = v && client ? [
    can("connections") && { href: "/connections", label: t.connections, icon: "connections" as const },
    can("companies") && { href: "/companies", label: t.companies, icon: "companies" as const },
    canManageTeam(v) && { href: "/team", label: "Team", icon: "team" as const },
    canManageTeam(v) && { href: "/settings", label: "Settings", icon: "settings" as const },
  ].filter((x): x is { href: string; label: string; icon: "connections" | "companies" | "team" | "settings" } => !!x) : [];
  const who = v?.name || v?.email || "";

  const nav = (
    <>
      <Link href="/" className="block px-1 pb-0.5" aria-label="Signalytics by Gildana"><Brand /></Link>

      {client && (
        <>
          <div className="flex items-center gap-2.5 rounded-2xl bg-bg px-2.5 py-1.5">
            {client.logoUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={client.logoUrl} alt="" className="h-[34px] w-[34px] rounded-[10px] bg-white object-contain" />
              : <span className="serif grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[10px] bg-forest text-[21px] text-lime">{client.name.slice(0, 1).toUpperCase()}</span>}
            <span className="min-w-0">
              <b className="block truncate text-sm">{client.name}</b>
              {sig && (
                <small className="mt-0.5 flex items-center gap-[3px] text-[11px] text-muted">
                  {sig.platforms.map((p) => <i key={p} className="h-2 w-2 rounded-full" style={{ background: PLATFORM_META[p].color }} title={PLATFORM_META[p].label} />)}
                  <span className={sig.platforms.length ? "ms-1" : ""}>{sig.count} {sig.count === 1 ? "account" : "accounts"}</span>
                </small>
              )}
            </span>
            {v?.isGildana && (
              <Link href="/admin/clients" title="Switch client" className="ms-auto text-[#8A958F] hover:text-forest">
                <svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true"><path d="M2 5l3-3 3 3M2 9l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </Link>
            )}
          </div>

          {ai && (
            <Link href="/ask" className="flex items-center gap-2.5 rounded-xl border-[1.5px] border-[#CDEBD9] bg-gradient-to-b from-[#F6FCF8] to-white px-3 py-2 text-[13px] text-muted transition hover:border-brand">
              <Icon name="ask" size={16} className="text-accent" /><span className="truncate">{ar ? "ابحث أو اسأل أي سؤال…" : "Search or ask anything…"}</span>
              <kbd className="ms-auto rounded-md border border-b-2 border-[#E1E6DF] bg-white px-1.5 font-sans text-[10.5px] text-muted">⌘K</kbd>
            </Link>
          )}

          {sig && can("actions") && <TodayCard open={sig.open} done={sig.done} ar={ar} />}

          <nav className="flex flex-col gap-0.5">
            {!client.onboardedAt && v && v.role !== "VIEWER" && !v.access && !v.modules.length && <NavLink href="/welcome" icon={<Icon name="star" />}>Get started</NavLink>}
            {GROUPS.map((g) => {
              const items = g.items.filter((i) => can(i.key));
              if (!items.length) return null;
              return (
                <div key={g.label(t)} className="flex flex-col gap-0.5">
                  <Group>{g.label(t)}</Group>
                  {items.map((i) => <NavLink key={i.key} href={i.path} icon={<Icon name={i.icon} />} right={rowRight(i.key, sig?.rows)}>{i.label(t)}</NavLink>)}
                </div>
              );
            })}
            {channels.length > 0 && (
              <>
                <Group>{ar ? "القنوات" : "Channels"}</Group>
                <div className="flex flex-wrap gap-1 px-1.5 py-0.5">{channels.map((c) => <ChipLink key={c.key} href={c.path} dot={c.dot}>{c.label(t)}</ChipLink>)}</div>
              </>
            )}
            {can("reports") && (
              <>
                <Group>{ar ? "المشاركة" : "Share"}</Group>
                <NavLink href="/reports" icon={<Icon name="reports" />}>{t.reports}</NavLink>
              </>
            )}
          </nav>
        </>
      )}

      {v?.isGildana && (
        <nav className="flex flex-col gap-0.5">
          <Group><span className="rounded-full bg-lime px-2 py-0.5 tracking-[0.08em] text-forest">Gildana {t.admin}</span></Group>
          <NavLink href="/admin/clients" icon={<Icon name="clients" />}>{v.isAdmin ? t.clients : "My clients"}</NavLink>
          {v.isAdmin && <NavLink href="/admin/requests" icon={<Icon name="inbox" />} right={newJoins > 0 ? <span className="rounded-full bg-[#FDF2DC] px-1.5 text-[11px] font-bold text-[#9A6A0C]">{newJoins}</span> : undefined}>Join requests</NavLink>}
          {v.isAdmin && <NavLink href="/admin/access" icon={<Icon name="key" />}>Access requests</NavLink>}
          {v.isAdmin && <NavLink href="/admin/health" icon={<Icon name="health" />}>{t.health}</NavLink>}
          {v.isAdmin && <NavLink href="/admin/platforms" icon={<Icon name="plug" />}>Platforms</NavLink>}
          {v.isAdmin && <NavLink href="/admin/team" icon={<Icon name="team" />}>Gildana team</NavLink>}
          {client && (
            <form action={exitWorkspaceAction}>
              <button className="flex w-full items-center gap-2.5 rounded-xl px-2 py-[7px] text-start text-[13.5px] text-side-ink hover:bg-bg">
                <Icon name="leave" className="text-[#7D8A83]" /><span className="truncate">Leave {client.name}</span>
              </button>
            </form>
          )}
        </nav>
      )}

      <div className="mt-auto flex flex-col gap-2 pt-2">
        {sig && sig.count > 0 && (
          <Link href="/connections" className="flex items-center gap-3 rounded-[14px] bg-bg px-3 py-2 hover:bg-mint">
            <span className={`h-[9px] w-[9px] shrink-0 rounded-full ${sig.broken ? "bg-[#F3B547] shadow-[0_0_0_4px_rgba(243,181,71,.18)]" : "bg-brand shadow-[0_0_0_4px_rgba(18,183,106,.16),0_0_0_8px_rgba(18,183,106,.07)]"}`} />
            <span className="min-w-0 text-[12px] leading-snug">
              <b className="block truncate text-[13px]">{sig.broken ? `${sig.broken} of ${sig.count} need attention` : `All ${sig.count} accounts synced`}</b>
              <span className="block truncate text-muted">{ago(sig.last)} · updates automatically</span>
            </span>
          </Link>
        )}
        <div className="flex items-center gap-1.5">
          {setup.map((s) => <IconLink key={s.href} href={s.href} label={s.label}><Icon name={s.icon} size={16} /></IconLink>)}
          <form action={setLangAction} className="ms-auto">
            <input type="hidden" name="lang" value={lang === "ar" ? "en" : "ar"} />
            <button title={lang === "ar" ? "English" : "العربية"} className="grid h-[34px] min-w-9 place-items-center rounded-[10px] bg-forest px-2.5 text-sm text-white hover:opacity-90">{lang === "ar" ? "En" : "ع"}</button>
          </form>
        </div>
        <div className="flex items-center gap-2.5 border-t border-line px-1 pt-2">
          <Link href="/account" title="My account" className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#D7F7C2] text-sm font-bold text-forest">{who.slice(0, 1).toUpperCase()}</span>
            <span className="min-w-0">
              <b className="block truncate text-[13px]">{who}</b>
              {v && <small className="block truncate text-[11px] text-muted">{ROLE_LABEL[v.role]}{client ? ` · ${client.name}` : ""}</small>}
            </span>
          </Link>
          <form action={logoutAction}>
            <button title={t.logout} aria-label={t.logout} className="grid h-8 w-8 place-items-center rounded-lg text-muted hover:bg-bg hover:text-forest"><Icon name="logout" size={16} /></button>
          </form>
        </div>
      </div>
    </>
  );

  return (
    <div className="min-h-screen md:flex">
      <Suspense fallback={null}><ClickFeedback /></Suspense>
      <MobileNav client={client?.name} who={client ? who : undefined} ar={ar} tabs={client ? [
        can("overview") && { href: "/overview", label: ar ? "الرئيسية" : "Home", icon: "overview" as const },
        can("campaigns") && { href: "/campaigns", label: t.campaigns, icon: "campaigns" as const },
        can("actions") && { href: "/actions", label: ar ? "اليوم" : "Today", icon: "todo" as const, badge: sig?.open },
        ai && { href: "/ask", label: ar ? "اسأل" : "Ask", icon: "ask" as const },
      ].filter((x) => !!x) as { href: string; label: string; icon: "overview" | "campaigns" | "todo" | "ask"; badge?: number }[] : []}>{nav}</MobileNav>
      <aside className="no-print sticky top-3.5 m-3.5 me-0 hidden h-[calc(100vh-28px)] w-[264px] shrink-0 flex-col gap-2 overflow-y-auto rounded-[22px] border border-line bg-side bg-[radial-gradient(120%_150px_at_0%_0%,#EAF7EE_0%,rgba(255,255,255,0)_70%)] p-3.5 shadow-[0_1px_2px_rgba(16,32,26,.04),0_12px_32px_-18px_rgba(16,32,26,.18)] md:flex">
        {nav}
      </aside>
      <main className={`min-w-0 flex-1 p-4 md:px-7 md:py-6 ${client ? "pb-24 md:pb-6" : ""}`}>{children}</main>
    </div>
  );
}

/**
 * Title, a one-line subtitle, actions on the right and — for report pages — the
 * filter chips underneath. A <Filters> child is lifted out of the actions into
 * its own row, and its freshness shows as "● Updated 12 min ago" with Ask AI and
 * Share report next to it.
 */
export async function PageHeader({ title, sub, children, crumbs, badges, before, share = "/reports" }: {
  title: string; sub?: string; children?: React.ReactNode;
  /** "Campaigns / Meta / …" above the title. */
  crumbs?: { label: string; href?: string }[];
  /** Pills after the title (status, verdict…). */
  badges?: React.ReactNode;
  /** A pill before the title (the platform). */
  before?: React.ReactNode;
  /** Where "Share report" goes; false hides it. */
  share?: string | false;
}) {
  const kids = Children.toArray(children);
  const filters = kids.find((k): k is React.ReactElement<React.ComponentProps<typeof Filters>> => isValidElement(k) && k.type === Filters);
  const rest = kids.filter((k) => k !== filters);
  const v = filters ? await viewer() : null;
  const fresh = filters?.props.freshness;
  const ar = filters ? (await getLang()) === "ar" : false;
  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {crumbs && (
            <div className="mb-1 flex flex-wrap items-center gap-1 text-[13px] text-muted">
              {crumbs.map((c, i) => <span key={i} className="flex items-center gap-1">{i > 0 && <span>/</span>}{c.href ? <Link href={c.href} className="hover:text-ink">{c.label}</Link> : <span className="text-ink">{c.label}</span>}</span>)}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2.5">
            {before}
            <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{title}</h1>
            {badges}
          </div>
          {sub && <p className="mt-[3px] text-[13px] text-muted">{sub}</p>}
        </div>
        {(rest.length > 0 || filters) && (
          <div className="no-print flex flex-wrap items-center gap-2">
            {fresh && <span className="me-1.5 max-md:hidden"><LiveBadge updatedAt={fresh.updatedAt} syncing={fresh.syncing} /></span>}
            {rest}
            {v && v.clientId && canFeature(v, "general.ai_chat") && (
              <Link href="/ask" className="inline-flex items-center gap-1.5 max-md:hidden rounded-[10px] border border-line bg-panel px-3.5 py-2 text-[13px] font-semibold hover:bg-mint"><Icon name="ask" size={15} className="text-accent" />{ar ? "اسأل الذكاء الاصطناعي" : "Ask AI"}</Link>
            )}
            {share && v && v.clientId && canUse(v, "reports") && (
              <Link href={share} className="inline-flex items-center rounded-[10px] bg-forest px-3.5 py-2 text-[13px] font-semibold text-white hover:opacity-90">{ar ? "مشاركة التقرير" : "Share report"}</Link>
            )}
          </div>
        )}
      </div>
      {filters && <div className="mt-4">{cloneElement(filters, { noBadge: true })}</div>}
    </div>
  );
}
