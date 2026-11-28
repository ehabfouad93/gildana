import { fetchJson } from "@/lib/http";
import { setting } from "@/lib/settings";
import { PlatformError, type Connector, type RemoteAd, type RemoteAdSet, type RemoteCampaign, type TokenSet } from "../types";
import { adId, dateOf, gDate, micros, parseReport, rollup, statusOf } from "./normalize";

/**
 * Display & Video 360 (API v4) with reporting through the Bid Manager API v2.
 * Logs in with the Google OAuth client used for Google Ads. Partner →
 * advertiser (= ad account) → campaign → insertion order → line item (= ad
 * set) → creative (ad = creative in a line item).
 */

const DV = "https://displayvideo.googleapis.com/v4";
const DBM = "https://doubleclickbidmanager.googleapis.com/v2";
export const DV360_SCOPE = "https://www.googleapis.com/auth/display-video https://www.googleapis.com/auth/doubleclickbidmanager";

const auth = (t: string) => ({ Authorization: `Bearer ${t}`, "content-type": "application/json" });
export const dvGet = <T = any>(t: string, path: string) => fetchJson<T>(`${DV}/${path}`, { headers: auth(t) });
export const dvSend = <T = any>(t: string, method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  fetchJson<T>(`${DV}/${path}`, { method, headers: auth(t), body: body == null ? undefined : JSON.stringify(body), tries: 1 });

/** Every page of a list call. */
async function all<T>(t: string, path: string, key: string): Promise<T[]> {
  const out: T[] = [];
  let token = "";
  for (let i = 0; i < 100; i++) {
    const r: any = await dvGet(t, `${path}${path.includes("?") ? "&" : "?"}pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
    out.push(...(r[key] ?? []));
    token = r.nextPageToken ?? "";
    if (!token) break;
  }
  return out;
}

async function token(params: Record<string, string>): Promise<TokenSet> {
  const r: any = await fetchJson("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: setting("GOOGLE_ADS_CLIENT_ID"), client_secret: setting("GOOGLE_ADS_CLIENT_SECRET"), ...params }),
  });
  return { accessToken: r.access_token, refreshToken: r.refresh_token, expiresAt: new Date(Date.now() + (r.expires_in ?? 3600) * 1000), scopes: r.scope };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs a one-off Bid Manager report for one advertiser and returns its CSV. */
async function report(t: string, advertiserId: string, from: string, to: string): Promise<string> {
  const q: any = await fetchJson(`${DBM}/queries`, {
    method: "POST", headers: auth(t), tries: 1,
    body: JSON.stringify({
      metadata: { title: `Gildana Insights ${advertiserId} ${from}..${to}`, dataRange: { range: "CUSTOM_DATES", customStartDate: gDate(from), customEndDate: gDate(to) }, format: "CSV" },
      params: {
        type: "STANDARD",
        groupBys: ["FILTER_DATE", "FILTER_MEDIA_PLAN", "FILTER_LINE_ITEM", "FILTER_CREATIVE_ID"],
        filters: [{ type: "FILTER_ADVERTISER", value: advertiserId }],
        metrics: ["METRIC_IMPRESSIONS", "METRIC_CLICKS", "METRIC_TOTAL_CONVERSIONS", "METRIC_TOTAL_MEDIA_COST_ADVERTISER", "METRIC_RICH_MEDIA_VIDEO_COMPLETIONS"],
      },
      schedule: { frequency: "ONE_TIME" },
    }),
  });
  try {
    const run: any = await fetchJson(`${DBM}/queries/${q.queryId}:run?synchronous=false`, { method: "POST", headers: auth(t), body: "{}", tries: 1 });
    const reportId = run.key?.reportId;
    for (let i = 0; i < 60; i++) {
      const r: any = await fetchJson(`${DBM}/queries/${q.queryId}/reports/${reportId}`, { headers: auth(t) });
      const state = r.metadata?.status?.state;
      if (state === "DONE") {
        const res = await fetch(r.metadata.googleCloudStoragePath);
        if (!res.ok) throw new PlatformError(`DV360 report download failed (HTTP ${res.status})`, res.status, true);
        return await res.text();
      }
      if (state === "FAILED") throw new PlatformError("DV360 report failed", 500, true);
      await sleep(Math.min(20_000, 2_000 * (i + 1)));
    }
    throw new PlatformError("DV360 report took too long; it will be retried", 504, true);
  } finally {
    await fetchJson(`${DBM}/queries/${q.queryId}`, { method: "DELETE", headers: auth(t), tries: 1 }).catch(() => {});
  }
}

export const dv360: Connector = {
  platform: "DV360",
  skipLive: true,
  configured: () => !!(setting("GOOGLE_ADS_CLIENT_ID") && setting("GOOGLE_ADS_CLIENT_SECRET")),

  authUrl(state, redirectUri) {
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({ client_id: setting("GOOGLE_ADS_CLIENT_ID"), redirect_uri: redirectUri, response_type: "code", scope: DV360_SCOPE, access_type: "offline", prompt: "consent", include_granted_scopes: "true", state }).toString();
    return u.toString();
  },
  async exchange(code, redirectUri) {
    return { ...(await token({ code, redirect_uri: redirectUri, grant_type: "authorization_code" })), label: "Display & Video 360 login" };
  },
  refresh: (refreshToken) => token({ refresh_token: refreshToken, grant_type: "refresh_token" }),

  /** Every advertiser under every partner the login can reach; the partner is kept as parentId. */
  async listAccounts(t) {
    const partners = await all<any>(t, "partners", "partners");
    const out = [];
    for (const p of partners) {
      let advs: any[] = [];
      try { advs = await all<any>(t, `advertisers?partnerId=${p.partnerId}`, "advertisers"); } catch { continue; }
      for (const a of advs) {
        if (a.entityStatus === "ENTITY_STATUS_ARCHIVED") continue;
        out.push({ externalId: String(a.advertiserId), name: a.displayName, currency: a.generalConfig?.currencyCode ?? p.generalConfig?.currencyCode ?? "USD", timezone: a.generalConfig?.timeZone ?? p.generalConfig?.timeZone ?? "UTC", parentId: String(p.partnerId), status: statusOf(a.entityStatus), source: p.displayName ?? "chosen" });
      }
    }
    return out;
  },
  async getAccount(t, externalId) {
    const a: any = await dvGet(t, `advertisers/${externalId}`);
    return { externalId: String(a.advertiserId), name: a.displayName, currency: a.generalConfig?.currencyCode ?? "USD", timezone: a.generalConfig?.timeZone ?? "UTC", parentId: String(a.partnerId), status: statusOf(a.entityStatus) };
  },

  async fetchStructure(ctx) {
    const a = ctx.account.externalId, t = ctx.accessToken;
    const [camps, ios, lines, creatives] = await Promise.all([
      all<any>(t, `advertisers/${a}/campaigns`, "campaigns"), all<any>(t, `advertisers/${a}/insertionOrders`, "insertionOrders"),
      all<any>(t, `advertisers/${a}/lineItems`, "lineItems"), all<any>(t, `advertisers/${a}/creatives`, "creatives").catch(() => []),
    ]);
    const ioName = new Map(ios.map((io) => [String(io.insertionOrderId), io.displayName as string]));
    const campaigns: RemoteCampaign[] = camps.map((c) => ({
      externalId: String(c.campaignId), name: c.displayName, objective: String(c.campaignGoal?.campaignGoalType ?? "").replace(/^CAMPAIGN_GOAL_TYPE_/, ""), status: statusOf(c.entityStatus),
      totalBudget: c.campaignBudgets?.length ? c.campaignBudgets.reduce((s: number, b: any) => s + micros(b.budgetAmountMicros), 0) : undefined,
      startDate: dateOf(c.campaignFlight?.plannedDates?.startDate), endDate: dateOf(c.campaignFlight?.plannedDates?.endDate), raw: c,
    }));
    const adSets: RemoteAdSet[] = lines.map((l) => ({
      externalId: String(l.lineItemId), campaignExternalId: String(l.campaignId), name: `${l.displayName}${ioName.get(String(l.insertionOrderId)) ? ` · ${ioName.get(String(l.insertionOrderId))}` : ""}`,
      status: statusOf(l.entityStatus), optimizationGoal: String(l.lineItemType ?? "").replace(/^LINE_ITEM_TYPE_/, ""), bidStrategy: Object.keys(l.bidStrategy ?? {})[0],
      dailyBudget: l.budget?.maxAmount ? micros(l.budget.maxAmount) : undefined, targetingRaw: { insertionOrderId: String(l.insertionOrderId) }, targeting: [],
    }));
    const cr = new Map(creatives.map((c) => [String(c.creativeId), c]));
    const ads: RemoteAd[] = lines.flatMap((l) => (l.creativeIds ?? []).map((cid: string) => {
      const c = cr.get(String(cid));
      return { externalId: adId(String(l.lineItemId), String(cid)), adSetExternalId: String(l.lineItemId), campaignExternalId: String(l.campaignId), name: c?.displayName ?? `Creative ${cid}`, status: statusOf(c?.entityStatus ?? l.entityStatus), creativeExternalId: String(cid), format: String(c?.creativeType ?? "").replace(/^CREATIVE_TYPE_/, "").toLowerCase() };
    }));
    return { campaigns, adSets, ads };
  },

  async fetchStats(ctx, from, to) {
    const rows = parseReport(await report(ctx.accessToken, ctx.account.externalId, from, to));
    return { stats: rollup(rows, ctx.account.externalId) };
  },
};
