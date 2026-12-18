import { pageContext } from "@/lib/page";
import { PLATFORM_META } from "@/lib/platforms";
import { campaignTable } from "@/lib/queries";

/** "Download CSV" on the Campaigns page: the same campaigns and filters as the page, as a spreadsheet. */
export async function GET(req: Request) {
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const c = await pageContext(Promise.resolve(sp), "campaigns");
  const rows = await campaignTable(c.scope, c.range, { platform: c.platform });
  const esc = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const r2 = (n: number | null) => (n == null ? "" : Math.round(n * 100) / 100);
  const head = ["Campaign", "Platform", "Account", "Company", "Status", "Objective", `Spend (${c.scope.currency})`, "Impressions", "Clicks", "CTR %", "Leads", "Conversions", "Cost per lead", "Cost per conversion", "ROAS"];
  const body = rows.map((x) => [x.name, PLATFORM_META[x.platform].label, x.account.name, x.account.company?.name ?? "", x.status, x.objective, r2(x.m.spend), x.m.impressions, x.m.clicks, r2(x.m.ctr), x.m.leads, x.m.conversions, r2(x.m.cpl), r2(x.m.cpa), r2(x.m.roas)]);
  const csv = "\uFEFF" + [head, ...body].map((l) => l.map(esc).join(",")).join("\n");
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="campaigns-${c.range.from}-${c.range.to}.csv"`, "cache-control": "no-store" } });
}
