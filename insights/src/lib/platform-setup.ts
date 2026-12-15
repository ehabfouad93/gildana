import type { Platform } from "@prisma/client";

/**
 * What Gildana sets up once per platform so every client can connect with a
 * click, and how a client shares access instead of logging in. Shown on
 * Admin → Platforms and in the client's connect screens.
 */

export type Field = { key: string; label: string; secret?: boolean; placeholder?: string; help?: string };

export type PlatformSetup = {
  portal: { label: string; url: string };
  fields: Field[];
  /** Keys that must be set for the Connect button to go live. */
  required: string[];
  steps: string[];
  /** How a client gives Gildana access without logging in here. {id} is replaced by the agency id below. */
  share?: { idKey: string; idLabel: string; steps: string[]; accountIdHelp: string };
};

export const PLATFORM_SETUP: Record<Platform, PlatformSetup> = {
  META: {
    portal: { label: "Meta for Developers", url: "https://developers.facebook.com/apps" },
    fields: [
      { key: "META_APP_ID", label: "App ID" },
      { key: "META_APP_SECRET", label: "App secret", secret: true },
      { key: "META_LOGIN_CONFIG_ID", label: "Login configuration ID", help: "Facebook Login for Business → Configurations. Required for Business-type apps." },
      { key: "META_LOGIN_CONFIG_ID_WRITE", label: "Split-test configuration ID (optional)", help: "A second configuration that also includes ads_management." },
      { key: "AGENCY_META_BUSINESS_ID", label: "Gildana Business Manager ID", help: "Clients share ad accounts with this Business ID." },
    ],
    required: ["META_APP_ID", "META_APP_SECRET"],
    steps: [
      "Create an app: My Apps → Create app → use case “Other” → type “Business” → link Gildana’s Business Manager.",
      "Add the products “Facebook Login for Business” and “Marketing API”.",
      "Facebook Login for Business → Settings: turn on Client OAuth login, Web OAuth login and Enforce HTTPS; paste the redirect URI below into “Valid OAuth Redirect URIs”; Save.",
      "Facebook Login for Business → Configurations → Create: login variation “General”, token “User access token”, assets Ad accounts + Pages + Business, permissions ads_read, business_management, leads_retrieval, pages_show_list, pages_read_engagement. Copy its Configuration ID here.",
      "App settings → Basic: App domain = your Insights domain, add a privacy policy URL, then copy the App ID and App secret here.",
      "Business Settings → Security Center: start Business Verification.",
      "App Review → request Advanced Access for ads_read, business_management, leads_retrieval, pages_show_list, pages_read_engagement (ads_management only if you use split tests). Then switch the app to Live — after that any client can connect.",
      "Until review is approved, people with a role on the app (admins, developers, testers) can already connect.",
    ],
    share: {
      idKey: "AGENCY_META_BUSINESS_ID", idLabel: "Gildana Business ID",
      steps: [
        "Open Meta Business Settings (business.facebook.com/settings) → Accounts → Ad accounts.",
        "Select the ad account → “Assign partners” → enter Business ID {id} → give “View performance” (or “Manage campaigns”) → Save.",
        "Copy the ad account ID (shown under its name, e.g. 123456789) and request it below.",
      ],
      accountIdHelp: "Ad account ID, e.g. 123456789 or act_123456789",
    },
  },
  GOOGLE: {
    portal: { label: "Google Cloud Console", url: "https://console.cloud.google.com/apis/credentials" },
    fields: [
      { key: "GOOGLE_ADS_CLIENT_ID", label: "OAuth client ID" },
      { key: "GOOGLE_ADS_CLIENT_SECRET", label: "OAuth client secret", secret: true },
      { key: "GOOGLE_ADS_DEVELOPER_TOKEN", label: "Developer token", secret: true, help: "Google Ads manager account → Tools → API Center." },
      { key: "GOOGLE_ADS_LOGIN_CUSTOMER_ID", label: "Gildana manager (MCC) ID", placeholder: "1234567890", help: "Digits only. Clients link their accounts to this manager account." },
    ],
    required: ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN"],
    steps: [
      "Google Cloud Console: create a project → APIs & Services → enable “Google Ads API” (and “Google Search Console API” for SEO).",
      "OAuth consent screen: External, app name Gildana Insights, add your domain; add the scopes adwords and webmasters.readonly; publish it (Google verifies apps that use the adwords scope).",
      "Credentials → Create OAuth client ID → Web application → add both redirect URIs below → copy the client ID and secret here.",
      "Google Ads manager (MCC) account → Tools → API Center: copy the developer token and apply for Basic access (a new token works only on test accounts until approved).",
    ],
    share: {
      idKey: "GOOGLE_ADS_LOGIN_CUSTOMER_ID", idLabel: "Gildana manager account ID",
      steps: [
        "Gildana sends a link request from its manager account {id} — or the client asks for one.",
        "In Google Ads → Admin → Access and security → Managers, accept the request from {id}.",
        "Copy the 10-digit customer ID (top right in Google Ads, e.g. 123-456-7890) and request it below.",
      ],
      accountIdHelp: "Customer ID, e.g. 123-456-7890",
    },
  },
  LINKEDIN: {
    portal: { label: "LinkedIn Developers", url: "https://www.linkedin.com/developers/apps" },
    fields: [
      { key: "LINKEDIN_CLIENT_ID", label: "Client ID" },
      { key: "LINKEDIN_CLIENT_SECRET", label: "Client secret", secret: true },
      { key: "AGENCY_LINKEDIN_MEMBER", label: "Gildana LinkedIn member email", help: "Clients add this person to their ad account." },
    ],
    required: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
    steps: [
      "Create an app linked to Gildana’s LinkedIn company page.",
      "Products → request “Advertising API” (Marketing Developer Platform). LinkedIn reviews it.",
      "Auth → add the redirect URI below; copy the client ID and secret here.",
    ],
    share: {
      idKey: "AGENCY_LINKEDIN_MEMBER", idLabel: "Gildana LinkedIn member",
      steps: ["Campaign Manager → the ad account → Account settings → Manage access → add {id} as Viewer.", "Copy the account ID (in the Campaign Manager URL) and request it below."],
      accountIdHelp: "Ad account ID, e.g. 512345678",
    },
  },
  SNAPCHAT: {
    portal: { label: "Snapchat Business", url: "https://business.snapchat.com" },
    fields: [
      { key: "SNAPCHAT_CLIENT_ID", label: "Client ID" },
      { key: "SNAPCHAT_CLIENT_SECRET", label: "Client secret", secret: true },
      { key: "AGENCY_SNAPCHAT_MEMBER", label: "Gildana Snapchat member email" },
    ],
    required: ["SNAPCHAT_CLIENT_ID", "SNAPCHAT_CLIENT_SECRET"],
    steps: ["Business Manager → Business Details → OAuth Apps → create an app for the Marketing API.", "Add the redirect URI below; copy the client ID and secret here."],
    share: {
      idKey: "AGENCY_SNAPCHAT_MEMBER", idLabel: "Gildana Snapchat member",
      steps: ["Snapchat Ads Manager → Members → invite {id} and give access to the ad account.", "Copy the ad account ID and request it below."],
      accountIdHelp: "Ad account ID (from Ads Manager)",
    },
  },
  TIKTOK: {
    portal: { label: "TikTok for Business Developers", url: "https://business-api.tiktok.com/portal/apps" },
    fields: [
      { key: "TIKTOK_APP_ID", label: "App ID" },
      { key: "TIKTOK_APP_SECRET", label: "App secret", secret: true },
      { key: "AGENCY_TIKTOK_BC_ID", label: "Gildana Business Center ID" },
    ],
    required: ["TIKTOK_APP_ID", "TIKTOK_APP_SECRET"],
    steps: ["Create a Marketing API app and request the Ads Management / Reporting scopes.", "Set the advertiser redirect URL below; after approval copy the App ID and secret here."],
    share: {
      idKey: "AGENCY_TIKTOK_BC_ID", idLabel: "Gildana Business Center ID",
      steps: ["TikTok Business Center → Partners → add partner {id} → share the advertiser account with “Analyst” access.", "Copy the advertiser ID and request it below."],
      accountIdHelp: "Advertiser ID, e.g. 7012345678901234567",
    },
  },
  DV360: {
    portal: { label: "Google Cloud console", url: "https://console.cloud.google.com/apis/library/displayvideo.googleapis.com" },
    fields: [],
    // Uses the Google Ads OAuth client (same Google Cloud project).
    required: ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET"],
    steps: [
      "In the Google Cloud project used for Google Ads: APIs & Services → Library → enable “Display & Video 360 API” and “DoubleClick Bid Manager API”.",
      "OAuth consent screen → add the scopes …/auth/display-video and …/auth/doubleclickbidmanager.",
      "Credentials → the OAuth client used for Google Ads → add the DV360 redirect URI below.",
      "In DV360, the person who connects needs at least Read & write access to the partner or advertisers (Standard user) — or Read only to report only.",
    ],
  },
  STACKADAPT: {
    portal: { label: "StackAdapt", url: "https://app.stackadapt.com" },
    fields: [],
    required: [],
    steps: [
      "Nothing to set up here: each client connects with their own StackAdapt API key (StackAdapt → account settings / your StackAdapt contact provides GraphQL API access).",
      "Connecting checks the key and the API's schema; any mismatch is shown on the connection so it can be fixed before data is relied on.",
    ],
  },
};

export const GENERAL_FIELDS: Field[] = [
  { key: "SMTP_HOST", label: "Mail server (SMTP host)", placeholder: "mail.gildana.net", help: "From your email provider. For email hosted on cPanel: mail.yourdomain.com or the hosting server name." },
  { key: "SMTP_PORT", label: "Port", placeholder: "465", help: "465 (SSL) or 587 (STARTTLS)." },
  { key: "SMTP_USER", label: "Mailbox (username)", placeholder: "noreply@gildana.net", help: "The full email address of the mailbox that sends." },
  { key: "SMTP_PASS", label: "Mailbox password", secret: true },
  { key: "MAIL_FROM", label: "Send emails as (optional)", placeholder: "Gildana Insights <noreply@gildana.net>", help: "Defaults to the mailbox above." },
  { key: "ANTHROPIC_API_KEY", label: "Claude API key", secret: true, help: "GEO reviews, AI-visibility checks and Claude's interest suggestions." },
  { key: "OPENAI_API_KEY", label: "OpenAI API key", secret: true, help: "Optional — ChatGPT in the GEO \"are we the answer?\" checks (with web search), and OpenAI's interest suggestions next to Claude's. From platform.openai.com → API keys." },
  { key: "OPENAI_MODEL", label: "OpenAI model (optional)", placeholder: "gpt-6-astra", help: "The model id from your OpenAI account. Leave empty for the default." },
  { key: "PERPLEXITY_API_KEY", label: "Perplexity API key", secret: true, help: "Optional — adds Perplexity to the GEO AI-visibility checks. From perplexity.ai → Settings → API." },
  { key: "PERPLEXITY_MODEL", label: "Perplexity model (optional)", placeholder: "sonar", help: "Leave empty for sonar." },
  { key: "GEMINI_API_KEY", label: "Gemini API key", secret: true, help: "Optional — adds Gemini (grounded with Google Search) to the GEO AI-visibility checks. From aistudio.google.com → Get API key." },
  { key: "GEMINI_MODEL", label: "Gemini model (optional)", placeholder: "gemini-2.5-flash", help: "The model id from Google AI Studio. Leave empty for the default." },
  { key: "PAGESPEED_API_KEY", label: "PageSpeed Insights API key", secret: true, help: "Optional — higher quota for Core Web Vitals." },
];

export const SETTING_KEYS: string[] = [
  ...Object.values(PLATFORM_SETUP).flatMap((p) => p.fields.map((f) => f.key)),
  ...GENERAL_FIELDS.map((f) => f.key),
  "CLAIMS_AUTO_APPROVE",
  "SMTP_URL",
];
