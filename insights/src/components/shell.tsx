import Link from "next/link";
import { exitWorkspaceAction } from "@/app/actions/admin";
import { logoutAction, setLangAction } from "@/app/actions/auth";
import { db } from "@/lib/db";
import { getDict, getLang } from "@/lib/i18n";
import type { ModuleKey } from "@/lib/modules";
import { PLATFORM_META } from "@/lib/platforms";
import { ROLE_LABEL, accessWhere, canFeature, canManageTeam, canUse, getViewer, type Viewer } from "@/lib/tenancy";
import { Brand } from "./brand";
import { Icon, type IconName } from "./icons";
import { MobileNav } from "./mobile-nav";
import { ChipLink, IconLink, NavLink } from "./nav-link";

type Dict = Awaited<ReturnType<typeof getDict>>;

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
  return { count: accounts.length, broken, last, platforms, open, done };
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
        <small className="block truncate text-[11.5px] text-forest-ink">{ar ? (open ? `${open} للمراجعة` : "لا شيء الآن") : open ? `${open} ${open === 1 ? "thing" : "things"} to review` : "All clear for now"}</small>
      </span>
      <span className="ms-auto grid h-7 w-7 shrink-0 place-items-center rounded-full bg-lime font-bold text-forest rtl:rotate-180">→</span>
    </Link>
  );
}

const Group = ({ children }: { children: React.ReactNode }) => (
  <div className="px-2 pb-0.5 pt-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-[#9AA49E]">{children}</div>
);

export async function Shell({ children }: { children: React.ReactNode }) {
  const v = await getViewer();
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
          </div>

          {ai && (
            <Link href="/ask" className="flex items-center gap-2.5 rounded-xl border-[1.5px] border-[#CDEBD9] bg-gradient-to-b from-[#F6FCF8] to-white px-3 py-2 text-[13px] text-muted transition hover:border-brand">
              <Icon name="ask" size={16} className="text-accent" /><span className="truncate">{ar ? "اسأل أي سؤال…" : "Ask anything…"}</span>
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
                  {items.map((i) => <NavLink key={i.key} href={i.path} icon={<Icon name={i.icon} />}>{i.label(t)}</NavLink>)}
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
          <Link href="/connections" className="flex items-center gap-2.5 rounded-xl bg-bg px-3 py-1.5 hover:bg-mint">
            <span className={`h-[9px] w-[9px] shrink-0 rounded-full ${sig.broken ? "bg-[#F3B547] shadow-[0_0_0_4px_rgba(243,181,71,.18)]" : "bg-brand shadow-[0_0_0_4px_rgba(18,183,106,.16),0_0_0_8px_rgba(18,183,106,.07)]"}`} />
            <span className="min-w-0 truncate text-[12px]">
              <b>{sig.broken ? `${sig.broken} of ${sig.count} need attention` : `All ${sig.count} accounts synced`}</b>
              <span className="text-muted"> · {ago(sig.last)}</span>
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
      <MobileNav>{nav}</MobileNav>
      <aside className="no-print sticky top-3.5 m-3.5 me-0 hidden h-[calc(100vh-28px)] w-[264px] shrink-0 flex-col gap-2 overflow-y-auto rounded-[22px] border border-line bg-side bg-[radial-gradient(120%_150px_at_0%_0%,#EAF7EE_0%,rgba(255,255,255,0)_70%)] p-3.5 shadow-[0_1px_2px_rgba(16,32,26,.04),0_12px_32px_-18px_rgba(16,32,26,.18)] md:flex">
        {nav}
      </aside>
      <main className="min-w-0 flex-1 p-4 md:px-7 md:py-6">{children}</main>
    </div>
  );
}

export function PageHeader({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{title}</h1>
        {sub && <p className="mt-0.5 text-sm text-muted">{sub}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}
