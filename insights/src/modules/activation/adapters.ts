import { createHash } from "node:crypto";
import type { Platform } from "@prisma/client";
import { fetchJson } from "@/lib/http";
import { setting } from "@/lib/settings";
import { PlatformError } from "@/platforms/types";
import { act, metaGet, metaPost } from "@/platforms/meta/write";

/**
 * Customer-list audiences on the ad platforms, through their official APIs.
 * Each platform wants phones hashed in its own format, so hashing happens here,
 * from the normalised value (digits with country code / lower-case email).
 */

export type DestCtx = { token: string; accountExternalId: string; parentId: string | null; demo: boolean };
export type People = { phones: string[]; emails: string[] }; // platform-ready hashes
/** What the platform itself says about the audience; null fields = not reported. */
export type SizeInfo = { low: number | null; high: number | null; note: string };

export interface Activator {
  /** Hashes in the platform's format, from normalised values. Pure. */
  hash(type: "phone" | "email", normalised: string): string;
  create(ctx: DestCtx, name: string, description: string): Promise<string>;
  /** Platforms that can't create an empty list do it with the first upload. */
  createWith?(ctx: DestCtx, name: string, p: People): Promise<string>;
  add(ctx: DestCtx, id: string, p: People): Promise<unknown>;
  remove(ctx: DestCtx, id: string, p: People): Promise<unknown>;
  size(ctx: DestCtx, id: string): Promise<SizeInfo>;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const chunks = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// ───────── Meta: custom audience from a customer list ─────────

export const meta: Activator = {
  // Meta: phone as digits with country code, no "+"; email lower-case.
  hash: (_t, v) => sha(v),
  async create(ctx, name, description) {
    const r = await metaPost<{ id: string }>(`${act(ctx.accountExternalId)}/customaudiences`, ctx.token, { name, subtype: "CUSTOM", customer_file_source: "USER_PROVIDED_ONLY", description });
    return String(r.id);
  },
  async add(ctx, id, p) {
    const out = [];
    for (const [schema, list] of [["PHONE_SHA256", p.phones], ["EMAIL_SHA256", p.emails]] as const)
      for (const part of chunks(list, 10_000)) out.push(await metaPost(`${id}/users`, ctx.token, { payload: { schema, data: part } }));
    return out;
  },
  async remove(ctx, id, p) {
    const out = [];
    // Graph API: a POST with method=DELETE removes the listed people.
    for (const [schema, list] of [["PHONE_SHA256", p.phones], ["EMAIL_SHA256", p.emails]] as const)
      for (const part of chunks(list, 10_000)) out.push(await metaPost(`${id}/users`, ctx.token, { method: "DELETE", payload: { schema, data: part } }));
    return out;
  },
  async size(ctx, id) {
    const r = await metaGet<{ approximate_count_lower_bound?: number; approximate_count_upper_bound?: number; operation_status?: { description?: string } }>(id, ctx.token, { fields: "approximate_count_lower_bound,approximate_count_upper_bound,operation_status" });
    const low = Number(r.approximate_count_lower_bound), high = Number(r.approximate_count_upper_bound);
    if (!(low > 0)) return { low: null, high: null, note: r.operation_status?.description || "Meta hasn't reported a size (it shows sizes only from about 1,000 matched people)." };
    return { low, high: high > 0 ? high : null, note: "Meta's estimate of matched people" };
  },
};

// ───────── Google Ads: Customer Match user list ─────────

const gApi = () => `https://googleads.googleapis.com/${setting("GOOGLE_ADS_API_VERSION") || "v17"}`;
function gHeaders(ctx: DestCtx): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${ctx.token}`, "developer-token": setting("GOOGLE_ADS_DEVELOPER_TOKEN") ?? "", "content-type": "application/json" };
  const login = ctx.parentId || setting("GOOGLE_ADS_LOGIN_CUSTOMER_ID");
  if (login) h["login-customer-id"] = login.replace(/-/g, "");
  return h;
}
const cid = (ctx: DestCtx) => ctx.accountExternalId.replace(/-/g, "");
const gPost = <T,>(ctx: DestCtx, path: string, body: unknown) => fetchJson<T>(`${gApi()}/${path}`, { method: "POST", headers: gHeaders(ctx), body: JSON.stringify(body), tries: 1 });

async function googleJob(ctx: DestCtx, list: string, op: "create" | "remove", p: People) {
  const job = await gPost<{ resourceName: string }>(ctx, `customers/${cid(ctx)}/offlineUserDataJobs:create`, { job: { type: "CUSTOMER_MATCH_USER_LIST", customerMatchUserListMetadata: { userList: list } } });
  const ids = [...p.phones.map((h) => ({ hashedPhoneNumber: h })), ...p.emails.map((h) => ({ hashedEmail: h }))];
  for (const part of chunks(ids, 10_000))
    await gPost(ctx, `${job.resourceName}:addOperations`, { enablePartialFailure: true, operations: part.map((u) => ({ [op]: { userIdentifiers: [u] } })) });
  await gPost(ctx, `${job.resourceName}:run`, {});
  return { job: job.resourceName };
}

export const google: Activator = {
  // Google: phone in E.164 with "+", then SHA-256; email lower-case.
  hash: (t, v) => sha(t === "phone" ? `+${v}` : v),
  async create(ctx, name, description) {
    const r = await gPost<{ results: { resourceName: string }[] }>(ctx, `customers/${cid(ctx)}/userLists:mutate`, {
      operations: [{ create: { name, description, membershipLifeSpan: 10000, crmBasedUserList: { uploadKeyType: "CONTACT_INFO", dataSourceType: "FIRST_PARTY" } } }],
    });
    return r.results[0].resourceName;
  },
  add: (ctx, id, p) => googleJob(ctx, id, "create", p),
  remove: (ctx, id, p) => googleJob(ctx, id, "remove", p),
  async size(ctx, id) {
    const rows: any[] = await fetchJson(`${gApi()}/customers/${cid(ctx)}/googleAds:searchStream`, {
      method: "POST", headers: gHeaders(ctx),
      body: JSON.stringify({ query: `SELECT user_list.size_for_search, user_list.size_for_display, user_list.match_rate_percentage FROM user_list WHERE user_list.resource_name = '${id.replace(/'/g, "")}'` }),
    });
    const u = rows?.[0]?.results?.[0]?.userList;
    const search = Number(u?.sizeForSearch), display = Number(u?.sizeForDisplay);
    const best = Math.max(Number.isFinite(search) ? search : 0, Number.isFinite(display) ? display : 0);
    if (!best) return { low: null, high: null, note: "Google hasn't reported a size yet (it can take up to 48 hours, and small lists show 0)." };
    return { low: best, high: null, note: `Google list size (search ${search || 0}, display ${display || 0})${u?.matchRatePercentage ? `, match rate ${u.matchRatePercentage}%` : ""}` };
  },
};

// ───────── TikTok: DMP custom audience from a file ─────────

const TT = "https://business-api.tiktok.com/open_api/v1.3";
async function ttPost(ctx: DestCtx, path: string, body: Record<string, unknown>) {
  const r: any = await fetchJson(`${TT}${path}`, { method: "POST", headers: { "Access-Token": ctx.token, "content-type": "application/json" }, body: JSON.stringify({ advertiser_id: ctx.accountExternalId, ...body }), tries: 1 });
  if (r.code !== 0) throw new PlatformError(`TikTok: ${r.message} (${r.code})`, 400, false);
  return r.data;
}
async function ttUpload(ctx: DestCtx, type: "PHONE_SHA256" | "EMAIL_SHA256", hashes: string[]): Promise<string> {
  const text = hashes.join("\n");
  const form = new FormData();
  form.set("advertiser_id", ctx.accountExternalId);
  form.set("calculate_type", type);
  form.set("file_signature", createHash("md5").update(text).digest("hex"));
  form.set("file", new Blob([text], { type: "text/plain" }), "audience.txt");
  const res = await fetch(`${TT}/dmp/custom_audience/file/upload/`, { method: "POST", headers: { "Access-Token": ctx.token }, body: form });
  const r: any = await res.json().catch(() => ({ code: -1, message: `HTTP ${res.status}` }));
  if (r.code !== 0) throw new PlatformError(`TikTok upload: ${r.message} (${r.code})`, res.status, false);
  return String(r.data.file_path);
}
async function ttFiles(ctx: DestCtx, p: People) {
  const out: { type: "PHONE_SHA256" | "EMAIL_SHA256"; path: string }[] = [];
  if (p.phones.length) out.push({ type: "PHONE_SHA256", path: await ttUpload(ctx, "PHONE_SHA256", p.phones) });
  if (p.emails.length) out.push({ type: "EMAIL_SHA256", path: await ttUpload(ctx, "EMAIL_SHA256", p.emails) });
  return out;
}

export const tiktok: Activator = {
  // TikTok: phone in E.164 with "+", email lower-case, SHA-256.
  hash: (t, v) => sha(t === "phone" ? `+${v}` : v),
  // TikTok creates an audience from its first file; until then the destination waits for people.
  create: async () => "",
  async add(ctx, id, p) {
    const files = await ttFiles(ctx, p);
    for (const f of files) await ttPost(ctx, "/dmp/custom_audience/update/", { custom_audience_id: id, action: "APPEND", file_paths: [f.path], calculate_type: f.type });
    return files.length;
  },
  async remove(ctx, id, p) {
    const files = await ttFiles(ctx, p);
    for (const f of files) await ttPost(ctx, "/dmp/custom_audience/update/", { custom_audience_id: id, action: "DELETE", file_paths: [f.path], calculate_type: f.type });
    return files.length;
  },
  async size(ctx, id) {
    const d = await ttPost(ctx, "/dmp/custom_audience/get/", { custom_audience_ids: [id] });
    const n = Number(d?.list?.[0]?.audience_details?.cover_num);
    return n > 0 ? { low: n, high: null, note: "TikTok's matched audience size" } : { low: null, high: null, note: "TikTok hasn't reported a size yet." };
  },
};

/** TikTok's first upload creates the audience (it can't be created empty). */
export async function tiktokCreateWith(ctx: DestCtx, name: string, p: People): Promise<string> {
  const files = await ttFiles(ctx, p);
  if (!files.length) throw new Error("Nobody to upload yet.");
  const d = await ttPost(ctx, "/dmp/custom_audience/create/", { custom_audience_name: name.slice(0, 128), file_paths: [files[0].path], calculate_type: files[0].type });
  const id = String(d.custom_audience_id);
  for (const f of files.slice(1)) await ttPost(ctx, "/dmp/custom_audience/update/", { custom_audience_id: id, action: "APPEND", file_paths: [f.path], calculate_type: f.type });
  return id;
}

// ───────── demo ─────────

/** Demo accounts: records what would be sent; never invents a match count. */
export const demo: Activator = {
  hash: (_t, v) => sha(v),
  create: async (_c, name) => `demo-aud-${sha(name).slice(0, 10)}`,
  add: async (_c, _id, p) => ({ received: p.phones.length + p.emails.length }),
  remove: async (_c, _id, p) => ({ removed: p.phones.length + p.emails.length }),
  size: async () => ({ low: null, high: null, note: "Demo account — no platform to report matches." }),
};

// ───────── Display & Video 360: Customer Match (first-party) audience ─────────

const DV = "https://displayvideo.googleapis.com/v4";
const dvPost = <T,>(ctx: DestCtx, path: string, body: unknown) => fetchJson<T>(`${DV}/${path}`, { method: "POST", headers: { Authorization: `Bearer ${ctx.token}`, "content-type": "application/json" }, body: JSON.stringify(body), tries: 1 });
// One contact per hash: Insights sends phones and emails as separate identifiers of the same list.
const contacts = (p: People) => [...p.phones.map((h) => ({ hashedPhoneNumbers: [h] })), ...p.emails.map((h) => ({ hashedEmails: [h] }))];

export const dv360: Activator = {
  // Same format as Google Ads Customer Match: E.164 phone with "+", lower-case email, SHA-256.
  hash: (t, v) => sha(t === "phone" ? `+${v}` : v),
  create: async () => "",
  async createWith(ctx, name, p) {
    const first = contacts(p).slice(0, 10_000);
    if (!first.length) throw new Error("Nobody to upload yet.");
    const r = await dvPost<{ firstPartyAndPartnerAudienceId: string }>(ctx, `firstPartyAndPartnerAudiences?advertiserId=${ctx.accountExternalId}`, {
      displayName: name.slice(0, 240), description: "Synced from Gildana Insights customer audience", audienceType: "CUSTOMER_MATCH_CONTACT_INFO", membershipDurationDays: 540,
      contactInfoList: { contactInfos: first },
    });
    const id = String(r.firstPartyAndPartnerAudienceId);
    const rest = contacts(p).slice(10_000);
    for (const part of chunks(rest, 10_000)) await dvPost(ctx, `firstPartyAndPartnerAudiences/${id}:editCustomerMatchMembers`, { advertiserId: ctx.accountExternalId, addedContactInfoList: { contactInfos: part } });
    return id;
  },
  async add(ctx, id, p) {
    for (const part of chunks(contacts(p), 10_000)) await dvPost(ctx, `firstPartyAndPartnerAudiences/${id}:editCustomerMatchMembers`, { advertiserId: ctx.accountExternalId, addedContactInfoList: { contactInfos: part } });
    return { sent: p.phones.length + p.emails.length };
  },
  async remove(ctx, id, p) {
    for (const part of chunks(contacts(p), 10_000)) await dvPost(ctx, `firstPartyAndPartnerAudiences/${id}:editCustomerMatchMembers`, { advertiserId: ctx.accountExternalId, removedContactInfoList: { contactInfos: part } });
    return { removed: p.phones.length + p.emails.length };
  },
  async size(ctx, id) {
    const a: any = await fetchJson(`${DV}/firstPartyAndPartnerAudiences/${id}?advertiserId=${ctx.accountExternalId}`, { headers: { Authorization: `Bearer ${ctx.token}` } });
    const n = Number(a.activeDisplayAudienceSize ?? a.displayAudienceSize);
    return n > 0 ? { low: n, high: null, note: "DV360's active audience size" } : { low: null, high: null, note: "DV360 hasn't reported a size yet (small lists show no size)." };
  },
};

export const SUPPORTED: Platform[] = ["META", "GOOGLE", "TIKTOK", "DV360", "STACKADAPT"];

export function activatorFor(platform: Platform, isDemo: boolean): Activator {
  if (isDemo) return demo;
  if (platform === "META") return meta;
  if (platform === "GOOGLE") return google;
  if (platform === "TIKTOK") return tiktok;
  if (platform === "DV360") return dv360;
  if (platform === "STACKADAPT") throw new Error("StackAdapt customer lists aren't available through Insights yet — upload the list in StackAdapt (demo accounts can try the flow).");
  throw new Error(`${platform} customer-list audiences aren't supported yet.`);
}
