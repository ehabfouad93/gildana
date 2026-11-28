import type { Platform } from "@prisma/client";

/**
 * The contract every ad platform implements. Connectors only speak in the
 * platform's own external ids; src/worker/sync.ts maps them onto internal
 * rows. Money is in the account currency, dates are YYYY-MM-DD.
 */

export type TokenSet = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
  scopes?: string;
  externalUser?: string;
  label?: string;
};

export type RemoteAccount = {
  externalId: string; name: string; currency: string; timezone: string; status?: string; parentId?: string;
  /** Where the login reaches it: "chosen" (picked in the platform's dialog / the user's own), or the business it comes through. */
  source?: string;
};

export type RemoteCampaign = {
  externalId: string; name: string; objective: string; status: string;
  dailyBudget?: number; totalBudget?: number; startDate?: string; endDate?: string; raw?: unknown;
};

export type RemoteTargetingItem = { type: string; value: string; externalId?: string; exclude?: boolean };

export type RemoteAdSet = {
  externalId: string; campaignExternalId: string; name: string; status: string;
  optimizationGoal?: string; bidStrategy?: string; dailyBudget?: number;
  targetingRaw?: unknown; targeting: RemoteTargetingItem[];
};

export type RemoteAd = {
  externalId: string; adSetExternalId: string; campaignExternalId: string; name: string; status: string;
  /** The platform's creative id, shared by ads that reuse one creative. */
  creativeExternalId?: string;
  format?: string; headline?: string; body?: string; cta?: string; thumbUrl?: string; landingUrl?: string;
  previewUrl?: string; previewHtml?: string;
};

export type Metrics = {
  spend?: number; impressions?: number; reach?: number; clicks?: number; linkClicks?: number;
  conversions?: number; leads?: number; purchases?: number; value?: number; videoViews?: number; engagements?: number;
};

export type StatLevel = "ACCOUNT" | "CAMPAIGN" | "ADSET" | "AD";

export type RemoteStat = Metrics & { level: StatLevel; externalId: string; date: string; extra?: Record<string, unknown> };

export type RemoteBreakdown = Metrics & {
  level: StatLevel; externalId: string; date: string; dimension: string; bucket: string;
};

export type RemoteKeyword = Metrics & {
  externalId: string; campaignExternalId: string; adSetExternalId: string; text: string; matchType: string;
  status?: string; qualityScore?: number | null; date: string;
};

export type RemoteSearchTerm = Metrics & {
  campaignExternalId: string; adSetExternalId: string; term: string; keywordText?: string; matchType?: string; date: string;
};

export type RemotePlacement = Metrics & {
  campaignExternalId: string; kind: string; target: string; display?: string; date: string;
};

export type RemoteLead = {
  externalId: string; campaignExternalId?: string; adSetExternalId?: string; adExternalId?: string;
  formName?: string; createdAt: string; fields: Record<string, string>;
};

export type SyncContext = {
  accessToken: string;
  /** Quick live refresh: daily stats only (no breakdowns), to spare the platform's rate limits. */
  light?: boolean;
  account: { externalId: string; currency: string; timezone: string; parentId?: string };
  /** Interest split tests created from this app; only the demo connector needs them (real platforms return the ad sets themselves). */
  /** Demo only. `campaign` set = the arms live in a new campaign of their own instead of the source's. */
  splitTests?: { sourceAdSet: string; campaign?: { externalId: string; name: string }; /** an audience launched next to the source, which keeps running */ keepSource?: boolean; arms: { externalId: string; interest: RemoteTargetingItem; paused?: boolean; /** a mixed audience instead of one interest */ items?: RemoteTargetingItem[]; name?: string }[] }[];
};

export type StatsBundle = {
  stats: RemoteStat[];
  /** Absent on a light (live) refresh: stored breakdowns are then left as they are. */
  breakdowns?: RemoteBreakdown[];
  keywords?: RemoteKeyword[];
  searchTerms?: RemoteSearchTerm[];
  placements?: RemotePlacement[];
};

export interface Connector {
  platform: Platform;
  /** Whether the app credentials for this platform are present in the environment. */
  configured(): boolean;
  authUrl(state: string, redirectUri: string, opts?: { write?: boolean }): string;
  exchange(code: string, redirectUri: string): Promise<TokenSet>;
  refresh?(refreshToken: string): Promise<TokenSet>;
  listAccounts(accessToken: string): Promise<RemoteAccount[]>;
  /** One account by its id, when the login can read it (for "add by ID"). Throws the platform's reason otherwise. */
  getAccount?(accessToken: string, externalId: string): Promise<RemoteAccount>;
  fetchStructure(ctx: SyncContext): Promise<{ campaigns: RemoteCampaign[]; adSets: RemoteAdSet[]; ads: RemoteAd[] }>;
  fetchStats(ctx: SyncContext, from: string, to: string): Promise<StatsBundle>;
  /** `adIds`: only these ads (the ones that got leads in the window), when known. */
  fetchLeads?(ctx: SyncContext, from: string, to: string, adIds?: { ad: string; adSet: string; campaign: string }[]): Promise<RemoteLead[]>;
  /** Cheap check whether the account delivered anything in the window; false lets a sync skip the heavy calls. */
  hasActivity?(ctx: SyncContext, from: string, to: string): Promise<boolean>;
  /** Reporting runs as an offline job with hours of delay (DV360): skip the every-few-minutes live refresh. */
  skipLive?: boolean;
}

export class PlatformError extends Error {
  constructor(message: string, public readonly status = 0, public readonly retryable = false) {
    super(message);
  }
}

/**
 * The platform asked us to slow down for this account or app. Not a failure:
 * the sync waits `waitMs` and resumes without using up a retry.
 */
export class RateLimitError extends PlatformError {
  constructor(message: string, public readonly waitMs: number) {
    super(message, 429, true);
  }
}
