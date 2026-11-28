import { fetchJson } from "@/lib/http";
import { PlatformError, type Connector, type RemoteStat } from "../types";

/**
 * StackAdapt (GraphQL API). Each client connects with their own API token.
 *
 * The operations below follow StackAdapt's public GraphQL API as far as it
 * could be confirmed (endpoint, token header); field names that could not be
 * checked against the official reference are kept here in one place, and
 * `checkSchema` compares them with the live schema (introspection) when a key
 * is connected — any mismatch is shown on the connection instead of silently
 * returning wrong numbers.
 */

export const ENDPOINT = "https://api.stackadapt.com/graphql";

export async function gql<T = any>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const r: any = await fetchJson(ENDPOINT, {
    method: "POST", headers: { "content-type": "application/json", "X-Authorization": token, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }), tries: 2,
  });
  if (r?.errors?.length) throw new PlatformError(`StackAdapt: ${r.errors.map((e: any) => e.message).join("; ").slice(0, 400)}`, 400, false);
  return r.data as T;
}

/** What the integration reads and writes — compared with the live schema by `checkSchema`. */
export const USES = {
  query: ["advertisers", "campaigns", "campaignDelivery"],
  mutation: ["pauseCampaign", "resumeCampaign", "updateCampaign"],
};

const Q = {
  advertisers: `query Advertisers($after: String) { advertisers(first: 100, after: $after) { nodes { id name currency } pageInfo { hasNextPage endCursor } } }`,
  campaigns: `query Campaigns($advertiserId: ID!, $after: String) {
    campaigns(first: 200, after: $after, filterBy: { advertiserIds: [$advertiserId] }) {
      nodes { id name campaignStatus { state } campaignGroup { id name } }
      pageInfo { hasNextPage endCursor }
    } }`,
  delivery: `query Delivery($advertiserId: ID!, $from: ISO8601Date!, $to: ISO8601Date!) {
    campaignDelivery(filterBy: { advertiserIds: [$advertiserId] }, date: { from: $from, to: $to }, granularity: DAILY, dataType: TABLE) {
      ... on CampaignDeliveryOutcome { records { nodes { campaign { id } granularity { startTime } metrics { impressionsBigint clicksBigint conversionsBigint costBigint videoCompletedBigint } } } }
    } }`,
  pause: `mutation Pause($id: ID!) { pauseCampaign(input: { id: $id }) { campaign { id } userErrors { message } } }`,
  resume: `mutation Resume($id: ID!) { resumeCampaign(input: { id: $id }) { campaign { id } userErrors { message } } }`,
};

/** Root fields this integration needs that the live schema doesn't have (empty = all present). */
export async function checkSchema(token: string): Promise<{ missing: string[] }> {
  const d = await gql<any>(token, `query { __schema { queryType { fields { name } } mutationType { fields { name } } } }`);
  const q = new Set((d.__schema?.queryType?.fields ?? []).map((f: any) => f.name));
  const m = new Set((d.__schema?.mutationType?.fields ?? []).map((f: any) => f.name));
  return { missing: [...USES.query.filter((f) => !q.has(f)).map((f) => `query.${f}`), ...USES.mutation.filter((f) => !m.has(f)).map((f) => `mutation.${f}`)] };
}

async function pages<T>(token: string, query: string, key: string, vars: Record<string, unknown> = {}): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let i = 0; i < 50; i++) {
    const d: any = await gql(token, query, { ...vars, after });
    out.push(...(d[key]?.nodes ?? []));
    if (!d[key]?.pageInfo?.hasNextPage) break;
    after = d[key].pageInfo.endCursor;
  }
  return out;
}

const state = (s?: string) => { const x = String(s ?? "").toUpperCase(); return /LIVE|ACTIVE|RUNNING/.test(x) ? "ACTIVE" : /PAUSE/.test(x) ? "PAUSED" : /END|COMPLETE|ARCHIV/.test(x) ? "ENDED" : x || "UNKNOWN"; };

/** Delivery records → daily stats at campaign and account level (StackAdapt reports cost in the advertiser's currency). Pure. */
export function toStats(nodes: any[], accountId: string): RemoteStat[] {
  const acc = new Map<string, RemoteStat>();
  const add = (level: RemoteStat["level"], id: string, date: string, m: any) => {
    const k = `${level}|${id}|${date}`;
    const s = acc.get(k) ?? { level, externalId: id, date, spend: 0, impressions: 0, clicks: 0, conversions: 0, videoViews: 0 };
    s.spend! += Number(m.costBigint ?? m.cost ?? 0); s.impressions! += Number(m.impressionsBigint ?? m.impressions ?? 0); s.clicks! += Number(m.clicksBigint ?? m.clicks ?? 0);
    s.conversions! += Number(m.conversionsBigint ?? m.conversions ?? 0); s.videoViews! += Number(m.videoCompletedBigint ?? m.videoCompleted ?? 0);
    acc.set(k, s);
  };
  for (const n of nodes) {
    const date = String(n.granularity?.startTime ?? n.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !n.campaign?.id) continue;
    add("CAMPAIGN", String(n.campaign.id), date, n.metrics ?? {});
    add("ADSET", String(n.campaign.id), date, n.metrics ?? {});
    add("ACCOUNT", accountId, date, n.metrics ?? {});
  }
  return [...acc.values()];
}

export const stackadapt: Connector = {
  platform: "STACKADAPT",
  // Nothing to configure for Gildana: each client brings their own API token.
  configured: () => true,
  /** No OAuth: the "login" is a page in this app where the client pastes their API token. */
  authUrl(stateToken, redirectUri) {
    return `${new URL(redirectUri).origin}/connections/api-key/stackadapt?state=${encodeURIComponent(stateToken)}`;
  },
  async exchange(token) {
    const t = token.trim();
    if (t.length < 10) throw new PlatformError("That doesn't look like a StackAdapt API token.", 400, false);
    await gql(t, `query { __typename }`); // the token works
    return { accessToken: t, label: "StackAdapt API token" };
  },
  async listAccounts(t) {
    const advs = await pages<any>(t, Q.advertisers, "advertisers");
    return advs.map((a) => ({ externalId: String(a.id), name: a.name, currency: a.currency ?? "USD", timezone: "UTC", source: "chosen" }));
  },
  async fetchStructure(ctx) {
    const camps = await pages<any>(ctx.accessToken, Q.campaigns, "campaigns", { advertiserId: ctx.account.externalId });
    // StackAdapt: campaign group → campaigns. Groups become campaigns here, StackAdapt campaigns become ad sets.
    const groups = new Map<string, string>();
    for (const c of camps) groups.set(String(c.campaignGroup?.id ?? `nogroup-${c.id}`), c.campaignGroup?.name ?? c.name);
    return {
      campaigns: [...groups.entries()].map(([id, name]) => ({ externalId: id, name, objective: "", status: camps.some((c) => String(c.campaignGroup?.id ?? `nogroup-${c.id}`) === id && state(c.campaignStatus?.state) === "ACTIVE") ? "ACTIVE" : "PAUSED" })),
      adSets: camps.map((c) => ({ externalId: String(c.id), campaignExternalId: String(c.campaignGroup?.id ?? `nogroup-${c.id}`), name: c.name, status: state(c.campaignStatus?.state), targeting: [] })),
      ads: [],
    };
  },
  async fetchStats(ctx, from, to) {
    const d: any = await gql(ctx.accessToken, Q.delivery, { advertiserId: ctx.account.externalId, from, to });
    const nodes = d.campaignDelivery?.records?.nodes ?? [];
    // Campaign-level rows are keyed by the StackAdapt campaign; roll them up to their group for the campaign level.
    const structure = await this.fetchStructure(ctx);
    const group = new Map(structure.adSets.map((s) => [s.externalId, s.campaignExternalId]));
    return {
      stats: toStats(nodes, ctx.account.externalId).map((s) => (s.level === "CAMPAIGN" ? { ...s, externalId: group.get(s.externalId) ?? s.externalId } : s))
        .reduce<RemoteStat[]>((acc, s) => {
          const hit = acc.find((x) => x.level === s.level && x.externalId === s.externalId && x.date === s.date);
          if (!hit) acc.push({ ...s });
          else for (const k of ["spend", "impressions", "clicks", "conversions", "videoViews"] as const) hit[k] = (hit[k] ?? 0) + (s[k] ?? 0);
          return acc;
        }, []),
    };
  },
};

/** Pause / resume one StackAdapt campaign (an ad set here). */
export async function setCampaignStatus(token: string, id: string, to: "ACTIVE" | "PAUSED") {
  const d: any = await gql(token, to === "PAUSED" ? Q.pause : Q.resume, { id });
  const errs = (d.pauseCampaign ?? d.resumeCampaign)?.userErrors ?? [];
  if (errs.length) throw new PlatformError(`StackAdapt: ${errs.map((e: any) => e.message).join("; ")}`, 400, false);
}
