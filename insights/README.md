# Gildana Insights

One dashboard for every client's paid media — **Meta, Google Ads, LinkedIn, Snapchat and TikTok** — with deep campaign drill-downs, client reports and live share links, plus each company's **website**: GA-style analytics, click/scroll heatmaps, session replay, SEO audits and GEO (AI-search) readiness.

Next.js 15 (App Router) · TypeScript · PostgreSQL + Prisma · Auth.js · Tailwind · ECharts. A separate worker process runs the sync queue.

## Structure

```
Client (brand or agency)
 └ Company (one or many — an agency adds each brand it manages)
    └ Ad accounts, any number per platform, from any number of platform logins
```

Roles: **Admin** (Gildana — sees every client, opens any client's dashboard), **Client** (manages its companies, logins and links), **Viewer** (read-only).

## What's in it

| Area | Pages |
|---|---|
| Summary | `/overview` KPIs with period-over-period change, trend, platform/company split, top campaigns |
| Spend | `/spend` daily spend stacked by platform, by company/account/campaign, monthly budget |
| Performance | `/performance` metric explorer vs previous period, audience breakdowns, by account / campaign |
| Campaign drill-down | `/campaigns/[id]` ad sets · ads with creative preview · breakdowns (age, gender, age×gender heatmap, country, region, device, placement, hour, job title…) · targeting & interests ranked by results · leads with the ad set and interests they came from · Google keywords, search terms, placements |
| Audiences | `/audiences` every interest, audience, job title, keyword and placement ranked across all campaigns |
| Google | `/google` keyword (with quality score), search term and Display/YouTube placement performance |
| Reports | `/reports` build a report for the whole client, one company, one platform or one campaign; rolling or fixed range; optional password and expiry → live link `/s/[token]` with *Download PDF* |
| Websites | `/sites` → per site: **Setup** (tracking code, goals, replay) · **Analytics** (realtime, users/sessions/bounce/conversions vs previous period, channels incl. *AI assistants*, acquisition, pages, audience, events, funnels, **Ads → site**: ad spend joined to on-site behaviour by `utm_campaign`) · **Heatmaps** (clicks, rage and dead clicks, scroll reach, top elements; per device, over a live frame or a captured snapshot) · **Recordings** (journey timeline + rrweb replay) · **SEO** (technical audit with new/fixed per crawl, AI page fixes, keyword opportunities, competitors, sitemap/robots.txt generator, Search Console) · **GEO** (audit, per-page AI readiness, ready-to-paste llms.txt/JSON-LD, AI visibility in Claude/ChatGPT/Perplexity/Gemini with share of voice, AI-bot visits from access logs) |
| Setup | `/connections` connect logins (OAuth) and assign each ad account to a company · `/companies` |
| Public site | `/` one-page site for signed-out visitors (what Insights does, who it's for, FAQ) with the **Request to join** form · `/request` the same form on its own page, the link for ads, bios and signatures (UTM tags are kept) |
| Admin | `/admin/clients`, `/admin/clients/[id]` (users, settings), `/admin/health` (sync jobs, expired tokens), `/admin/requests` **Join requests**: work each one New → Contacted → open a workspace from it (client, owner, invitation email) or Decline; admins get an email for each new request |

Money is converted per account into the client's reporting currency (`src/lib/fx.ts`; rows in `FxRate` override the built-in rates).

**Per-interest and per-audience results.** Every number on the Targeting tab and `/audiences` is labelled with its source:

| Source | Where it comes from |
|---|---|
| Reported | The platform reports the segment itself — Google audience segments, topics and keywords; TikTok interest categories; LinkedIn job title, seniority, industry and company size; Snapchat interests where available. Stored as ad-set-level `seg_*` breakdowns. |
| Measured | An ad set that targets that one segment only. |
| Tested | An ad set created by an **interest split test** from the dashboard. |
| Estimated | Meta ad sets with several interests (Meta has no per-interest breakdown): split by a non-negative ridge regression fitted across all the account's ad sets (`src/lib/attribution.ts`). Shown only when the interest appears alone somewhere or in 3+ ad sets with different companions. |
| Ad-set ranking | Too little variation to separate it — the whole ad set's results, for ranking only. |

Leads are credited the same way: fully to a single-segment ad set's segment, otherwise shared by the model's weights.

**Interest split tests (Meta).** On a multi-interest Meta ad set, *Split test these interests* creates one ad set per chosen interest — same campaign, ads, optimisation, placements and other targeting, budget split evenly — all **paused**. It needs the `ads_management` permission: use *Connect with split tests* on the Ad accounts page (the normal connect stays read-only). Demo logins simulate it.

Meta also gets the closest splits it does offer: customer segment (`user_segment_key`: new / engaged / existing customers, Advantage+), frequency, and creative assets (headline, primary text, image, video, CTA — dynamic creative). Breakdowns an account doesn't support are skipped.

User guide (every section, building matched audiences, programmatic): [docs/USER-GUIDE.md](docs/USER-GUIDE.md). Server update steps: [docs/SERVER-DEPLOY.md](docs/SERVER-DEPLOY.md).

## Run locally

```bash
cp .env.example .env              # set AUTH_SECRET and ENCRYPTION_KEY
docker compose up -d db           # or any PostgreSQL 14+
npm install
npx prisma migrate deploy
npm run db:seed                   # admin + "Demo Agency" with demo logins on every platform
npm run worker -- --once          # load the demo data (or `npm run worker` to keep running)
npm run dev                       # http://localhost:3000
```

Logins after seeding: `admin@gildana.net` / `change-me-now` (from `SEED_ADMIN_*`), and `client@demo.local` / `demo1234`.

## Demo mode and real APIs

With `DEMO_MODE=true`, every platform offers a **demo login** that generates realistic, deterministic data — so the whole product works before API approvals arrive. When a platform's app credentials are set in `.env`, its **Connect** button runs the real OAuth flow instead.

| Platform | Connector | App credentials (`.env`) · OAuth redirect `{APP_URL}/api/oauth/<slug>/callback` |
|---|---|---|
| Meta | `src/platforms/meta` — campaigns/ad sets/ads, daily insights at 4 levels, 8 breakdowns (age, gender, age×gender, country, region, device, placement, hour), ad set targeting (interests, behaviours, audiences, geo…), lead ads, live ad previews | `META_APP_ID`, `META_APP_SECRET`; scopes `ads_read`, `leads_retrieval`, `business_management` |
| Google Ads | `src/platforms/google` — GAQL; MCC-aware account discovery; campaigns/ad groups/ads, ad group + campaign criteria, daily stats, age/gender/country/device/network/hour, keywords with quality score, search terms, Display/YouTube/app placements; token refresh | `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`, optional `GOOGLE_ADS_LOGIN_CUSTOMER_ID` |
| LinkedIn | `src/platforms/linkedin` — campaign groups/campaigns/creatives, targeting criteria (job titles, seniority, industry, company size, geo…), adAnalytics daily at 4 levels, job title/seniority/industry/company size/country pivots | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`; Marketing API access with `r_ads`, `r_ads_reporting` |
| Snapchat | `src/platforms/snapchat` — campaigns/ad squads/ads/creatives, targeting, daily stats at 4 levels, age/gender/country/OS | `SNAPCHAT_CLIENT_ID`, `SNAPCHAT_CLIENT_SECRET` |
| TikTok | `src/platforms/tiktok` — campaigns/ad groups/ads, targeting, BASIC reports at 4 levels, AUDIENCE reports (age, gender, country, platform, interest category) | `TIKTOK_APP_ID`, `TIKTOK_APP_SECRET` |

The connectors are written against each platform's current documentation and covered by unit tests on their normalisers. Meta is the first to run against live accounts; expect small field adjustments on the others when their API access is approved and the first real sync runs (errors show on `/admin/health`).

Connectors implement one interface (`src/platforms/types.ts`); `src/worker/sync.ts` maps any of them onto the warehouse.

## Website tracking

Each site gets a snippet from its Setup tab:

```html
<script async src="https://YOUR-APP/t.js" data-key="SITE_KEY"></script>
```

`t.js` is 2.6 KB gzipped and sends `text/plain` beacons (no CORS preflight) to `/api/collect`, which accepts only the site's domain and subdomains, drops bots and rate-limits per IP. Session replay uses rrweb served from this app (`/vendor`, copied from `node_modules` by `npm run vendor`), records a configurable share of sessions and masks every input. `gildana("event", name)` and `gildana("conversion", name, value)` track custom events; goals (a page prefix or an event name) mark sessions as converted.

A demo landing page ships at `/demo-site` with 30 days of generated visits (seed) — visiting it records real data too.

Real-estate events and identity (feed the Customers section):

```js
gildana("event", "payment_plan_view", { project: "porto-sokhna", unit: "2-bed" }) // also project_view, unit_view, price_view, meeting_booking…
gildana("identify", { phone: "+20100…", email: "…", name: "…", crm_id: "…", user_id: "…" })
gildana("consent", { analytics: true, ads: true, marketing: false })
```

WhatsApp (`wa.me`, `api.whatsapp.com`), `tel:` and PDF link clicks and video plays are recorded automatically. `data-identify="1"` on the tag makes a sent form with a phone or email field identify the visitor; `data-consent="required"` stores and sends nothing until `gildana("consent", { analytics: true })`. The only identifier is a random first-party id — no fingerprinting.

## Customers (CDP and identity graph)

One profile per person across ad leads, the website, CRM and WhatsApp (`src/modules/identity`, `src/modules/customers`).

- **Matching is deterministic**: CRM ID → account ID / WhatsApp ID → verified phone → phone → verified email → email. The website's anonymous id joins a profile only when that browser identifies itself; nothing is joined on IP, device or behaviour. Exact phone matches attach automatically; two existing profiles merge automatically only when both sides match on strong identifiers (CRM ID, verified phone, WhatsApp, account ID). Weaker matches (email only, a phone shared by two CRM contacts) go to **Customers → Identity review**. Every attach and merge stores its method, confidence and evidence, and merges can be undone.
- Brand workspaces share one identity space; an agency's companies each have their own, so different businesses never share profiles.
- Phones and emails are stored AES-GCM encrypted plus a SHA-256 hash of the normalised value (the form Meta, Google and TikTok accept for audience uploads). Who sees them in full is the “See phone numbers and emails” switch per team member.
- Scores are transparent rules (v1): purchase intent (last 30 days of actions, fading), customer value (budget vs project prices, purchases), identity confidence — each with its points listed. Conversion probability waits for CRM outcomes.
- The worker turns synced ad leads into profiles (`resolveLeads`, ~20 s of each minute); **Customers → Process now** does it on demand.
- **Projects** (Customers → Projects) are matched in URLs, event properties, campaign/form names, lead answers and API events.

REST API `/api/v1` (OpenAPI at `/api/v1/openapi.json`, Swagger UI at `/api/v1/docs`), authenticated with workspace keys from **Settings → API keys** (scopes `read`, `write`, `pii`; 600 calls/min) or the signed-in session: `GET /customers`, `/customers/{id}`, `/customers/{id}/timeline`, `/customers/{id}/scores`, `POST /customers/identify`, `/events/track`, `/events/batch` (deduplicated by `event_id`). Writes go to the audit log.

## Audiences, activation, journeys, CRM, predictions

All under **Customers** (tabs), built on the customer profiles above (`src/modules/{audiences,activation,journeys,crm,conversions,predict}`).

- **Audiences**: rule trees with AND / OR / NOT groups over events (count, project, last N days or a date range, "never did"), website visits, stage, project, scores (incl. next-step probability), consent, contact details, source, first/last seen, city, budget and other audiences. Live size preview while editing; compiled to one SQL query; re-evaluated every 15 minutes by the worker (entered / left kept). Templates include the brief's example (project + payment plan + 2 visits in 7 days + intent ≥ 60 + no reservation) and the suppression lists (meeting booked, purchasers).
- **Activation**: sync to Meta custom audiences, Google Customer Match and TikTok custom audiences — only hashed phones and emails, each in the platform's format; additions and removals follow the audience (removals use the hashes stored at send time, so deleted profiles are removed too). Consent: "leads and CRM contacts unless they said no" (default) or "only recorded consent". Match counts appear only when the platform reports them. A synced Meta audience opens the campaign wizard pre-filled (`/campaigns/new?include=<destination>&exclude=…`). Meta needs the `ads_management` login ("Connect with split tests").
- **Journeys**: funnel templates (awareness → features → units → payment plans → visit; missed meeting; owner referral). Each step is an audience (people sit in the furthest step they qualify for), plus an exit list used as the exclusion. Activating creates and syncs the audiences; each step's ad set is created from the wizard (with approvals when the workspace requires them). Nothing launches on its own.
- **CRM (Revenect or any CRM)**: `POST /api/v1/integrations/crm/{id}/webhook` with an HMAC signature, Bearer secret or `?token=`. Field paths and stage names are mapped per connection (English and Arabic defaults). WhatsApp messages arrive the same way; pricing and visit questions become buying signals. CSV import for history (Customers → Import). Demo workspaces can load demo CRM history.
- **Offline conversions**: qualified / meeting / reservation / purchase sent to the Meta Conversions API, Google (enhanced conversions for leads) and TikTok Events API per ad account, each event once, only for people of that account's company or with a lead from it.
- **Next-step prediction**: learned nightly from the workspace's own history — of everyone who reached a stage ≥ 30 days ago, how many moved on within 30 days, overall and per signal (payment plan twice, pricing questions, visit request, came back, no-show); cells under 30 people aren't used. Every profile shows the likely next step, probability, typical days, evidence and next best action (updated on every profile change). The table is visible under Customers → CRM & conversions.

API: `GET/POST /audiences`, `GET/PATCH /audiences/{id}`, `POST /audiences/{id}/evaluate|activate|sync`, `GET /audiences/{id}/insights`, `GET /customers/{id}/prediction`.

## Revenue, attribution, experiments, WhatsApp

- **Revenue** section: ad spend joined to CRM outcomes — leads (as the platforms report them), qualified, meetings booked / attended, reservations, sales, revenue — with CPL, CPQL, cost per meeting, attendance, cost per reservation, CAC and ROAS, by platform, campaign, ad set, ad, project, channel or month, with the usual filters. Outcomes are counted in the period they happened.
- **Attribution** (`src/modules/revenue`): touches are ad lead forms (campaign / ad set / ad) and website visits that came from ads, search, social, email or referrals (direct visits are not touches; a visit's campaign comes from `utm_campaign` = campaign id or exact name). Each outcome is credited under last-touch, first-touch, linear and position-based (40/20/40) with a 90-day window; outcomes with no touch stay as "Unattributed". Rebuilt nightly by the worker and on demand. Shown as *attributed*.
- **Incrementality**: holdout experiments on a synced audience — a random, stable share of members is never sent to the ad platforms; the difference in the chosen outcome (meeting, reservation, sale…) after entering the audience, with a 95% interval and p-value, is the *measured incremental* effect. Flags when there isn't enough data.
- **WhatsApp** (Customers → WhatsApp): conversations from the CRM webhook — who is waiting for a reply and how long, median reply time, pricing and visit questions, conversations that led to a meeting, per agent, and how meeting rates differ between fast and slow replies. Messages naming a project are tagged with it.

API: `GET /analytics/revenue?model=&by=&from=&to=`, `GET /analytics/funnel`, `GET/POST /experiments`, `GET /experiments/{id}`.

## Prediction models, personalisation, copilot

- **Models** (`src/modules/ml`, Revenue → Prediction models): one model per outcome — qualified, books a meeting, attends, reserves (from the previous stage) and buys within 90 days (from any open stage) — trained nightly in the worker on the workspace's own history. 25 signals per person, each computed only from what happened before the snapshot (no leakage); gradient-boosted trees in TypeScript (no extra service), time split (older 80 % train, newest 20 % check), Platt calibration, AUC / log-loss / Brier / deciles / calibration table. A model is put in use only with ≥ 50 people who reached the outcome, ≥ 15 of each kind in the recent check, AUC ≥ 0.6 and better than the Phase-2 stage estimate; otherwise the page says why. Each person's score lists the signals that moved it (tree-path contributions, in percentage points). Scores show on Customer 360, sort the customer list ("most likely to buy"), and are an audience condition.
- **Creative library** (Creatives → Creative library): imported from running ads, tagged by funnel message (awareness, features, units, payment plans, visit, re-engagement, owners — guessed from copy and ad set, editable), project, language and unit type, with 90-day spend, leads and CRM outcomes. Only approved creatives are used.
- **Next best actions** (Customers → Next actions): one action per person — answer WhatsApp, call now (high model chance / intent / visit request), re-book, remind, follow up after the visit, contract, referral, the right ad message, wait (contacted in the last 2 days) or leave alone (lost / no consent) — with reasons. Ad messages become self-updating audiences in one click; sales actions go to the team's to-do list (To-do → Team follow-ups). Journey steps list the approved creatives for their message and pre-fill them into the campaign wizard.
- **Copilot** (Ask AI): the ads data plus CRM outcomes and attribution, audiences, experiments, WhatsApp, models and the people most likely to buy (ids only — no names, phones or emails go to the AI). Answers link to the pages with the numbers, separate attributed from measured incremental, and can suggest to-dos that are added with one click. `POST /api/v1/copilot/ask`, `GET /api/v1/ml/models`.

## Programmatic (DSP gateway)

Programmatic buying goes through DSP partners — no own bidder. Advertisers on **Display & Video 360** (Google login, scopes display-video + doubleclickbidmanager; uses the Google Ads OAuth client — enable the Display & Video 360 API and the DoubleClick Bid Manager API in that Google Cloud project and add the `/api/oauth/dv360/callback` redirect URI) and **StackAdapt** (API token per client, pasted on the connect page) are ad accounts like any other: they sync to campaigns / line items / creatives and daily stats, so Revenue, attribution (`dclid`, `sapid`, utm source), reports and Ask AI include them.

- **Programmatic** section: campaigns and line items with spend, CPM, CTR, conversions, video completes and flight pacing; pause / resume suggestions go to To-do and are applied from there (DV360 line items and campaigns, StackAdapt campaigns). Budgets stay with the insertion order in the DSP.
- **New programmatic campaign** (DV360): campaign created paused, insertion order and line item as drafts, optional audience from Customers (synced as a DV360 Customer Match list) and approved creatives from the library.
- DV360 reports come from Bid Manager one-off queries (hours of delay), so DV360 only syncs on the full runs, not the 5-minute live refresh.
- StackAdapt: the API's field names couldn't be verified against StackAdapt's reference from here; connecting a token runs a schema check and shows any mismatch on the connection. Customer-list upload and campaign creation for StackAdapt are not wired yet (done in StackAdapt); demo logins exercise the full flow.

## Scale: ClickHouse, Redis / BullMQ, OpenTelemetry

`docker-compose.infra.yml` runs ClickHouse, Redis, an OpenTelemetry collector, Prometheus, Tempo and Grafana (dashboard "Gildana Insights" provisioned), all on 127.0.0.1. Each is optional: without its variable the app uses the Postgres / in-process path, and Admin → Sync health shows which mode is on.

- **ClickHouse** (`CLICKHOUSE_URL`): website page views, time-on-page / scroll and every interaction (clicks with coordinates) go to ClickHouse; business events (custom, conversion, form_submit, consent) are also kept in Postgres because audiences, models and attribution join them with customers. Until `npm run events:backfill` has copied older events, new ones go to both stores and reports read Postgres; after it, reports read ClickHouse (same results — checked on the demo site for pages, events, funnel, heatmap, scroll and clicked elements). `-- --drop-postgres` later removes the copied click / page-view rows from Postgres.
- **Redis / BullMQ** (`REDIS_URL`): `/api/collect` queues beacons and answers at once (worker writes them, 20 at a time); profile refreshes after website actions (debounced per person), CRM webhook batches over 50 records (202 + retries), and audience re-evaluation a minute after CRM changes.
- **OpenTelemetry** (`OTEL_EXPORTER_OTLP_ENDPOINT`): web and worker traces (HTTP, Prisma, every platform API call) and metrics (beacons, queue jobs, syncs, CRM records) → collector → Tempo / Prometheus → Grafana.
- **Governance**: per-workspace retention (`Client.retentionMonths`, default 25) — website sessions / page views / events / replays and WhatsApp messages older than that are deleted nightly; ClickHouse rows also expire after 25 months. Deleting a customer also deletes their website sessions and events; `GET /api/v1/customers/{id}/export` (pii scope) returns everything held about one person.
- **Load test**: `npm run load:collect -- --requests 2000 --concurrency 50`. Measured here on one machine: Postgres only 233 beacons/s (p95 271 ms); with Redis + ClickHouse 304/s (p95 263 ms) at the endpoint, the worker writing ~45 beacons/s behind it (bounded by per-session Postgres updates).

**Server set-up (once):** install Docker → `cp infra/.env.infra.example infra/.env.infra` (set passwords) → `docker compose -f docker-compose.infra.yml --env-file infra/.env.infra up -d` → add `CLICKHOUSE_URL`, `REDIS_URL`, `OTEL_EXPORTER_OTLP_ENDPOINT` to `.env` → deploy as usual → `npm run events:backfill`.

## SEO and GEO

A website is a domain or **one section of a domain** (`example.com/project-x`): tracking only counts pages under the path (so the code can sit in a shared template), and the SEO crawl, GEO audit, Search Console data and AI-bot log stay inside it. Two sites can track different sections of the same domain.

Crawls and audits are queued from the site pages and run in the worker. The crawler respects robots.txt, follows the sitemap (including sitemap indexes) and internal links, and records per-page facts and issues.

- **Technical audit**: on-page issues plus broken internal links (on the page that has them), outgoing links that are gone (404/410/5xx or a domain that doesn't exist — sites that block crawlers aren't counted), redirect chains and links to redirects, sitemap coverage (listed pages that fail, redirect or are noindex; indexable pages missing from it), near-duplicate pages (SimHash), structured data that isn't valid JSON or misses required fields, hreflang codes / return links / self-reference, pages more than 3 clicks deep, mixed content. Each crawl shows what's **new and fixed** since the previous one; sites re-crawl **weekly** (switchable).
- **Pages & AI fixes**: the pages with the heaviest issues first; "Suggest fixes" has Claude (or OpenAI) write a title, meta description, H1, opening answer, FAQ (with FAQPage JSON-LD) and target searches from the live page — facts only from the page.
- **Keyword opportunities** (Search Console, last 28 days): searches on positions 4–20 with the extra clicks of reaching #3, ranking pages with a CTR under half the usual for their position, searches where 2+ pages compete, and pages that lost 30%+ of clicks vs the 28 days before.
- **Competitors**: up to 3 sites (or sections), crawled 40 pages each with the weekly crawl: SEO health, AI readiness, content depth, structured data, FAQs, errors, speed, Core Web Vitals, sitemap/robots/llms.txt side by side.
- **Sitemap & robots.txt**: generated from the crawl's indexable pages (with lastmod) and a robots.txt with separate choices for AI assistants' search (needed to be cited) and AI training bots, plus paths to keep out — preview, copy or download.
- **GEO**: the audit reads up to 30 pages of the section; each page gets an AI-readiness score with what to add. **Ready-to-paste fixes**: llms.txt, Organization (or LocalBusiness…) and WebSite JSON-LD, and FAQPage JSON-LD per page, built from the site's own content. **AI visibility** asks every connected assistant — Claude (with and without web search), ChatGPT (Responses API with web search), Perplexity and Gemini (grounded with Google Search) — each tracked question weekly: brand named, rank, site cited, sources, other names; share of voice per engine and a weekly trend; suggested questions from the audit and Search Console. "Test engines" checks each key and response format. **AI bot visits**: upload the web server access log (nginx/Apache combined, plain or .gz) or send it daily to `POST /api/v1/sites/{id}/access-log` (API key with "write"); hits per bot (GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot, Google-Extended…), per day, per page and error rate. Bots are recognised by user agent.

Optional:

| Env | Enables |
|---|---|
| `CHROMIUM_PATH` | heatmap page snapshots and the GEO "readable without JavaScript" render check (any Chrome/Chromium binary; `npx playwright-core install chromium` also works) |
| `PAGESPEED_API_KEY` | higher PageSpeed Insights quota for Core Web Vitals (works without a key at low volume; public sites only) |
| `GSC_CLIENT_ID`, `GSC_CLIENT_SECRET` | Search Console connect (falls back to the Google Ads OAuth client); redirect URI `{APP_URL}/api/oauth/gsc/callback` |
| `ANTHROPIC_API_KEY` | Claude GEO review, suggested questions, per-page AI fixes and AI-visibility checks (`CLAUDE_MODEL`, default `claude-opus-5-5`); refused requests use the API's server-side fallback |
| `OPENAI_API_KEY` (`OPENAI_MODEL`) | ChatGPT in AI visibility (with web search) and AI fixes when Claude isn't set |
| `PERPLEXITY_API_KEY` (`PERPLEXITY_MODEL`, default `sonar`) | Perplexity in AI visibility |
| `GEMINI_API_KEY` (`GEMINI_MODEL`, default `gemini-2.5-flash`) | Gemini grounded with Google Search in AI visibility |

All keys can also be set in Admin → Platforms. The ChatGPT, Perplexity and Gemini connectors follow those APIs' published HTTP formats and read several known response layouts; use "Test engines" on the GEO page after adding a key.

## Running it as a SaaS

Clients never handle API keys. Gildana sets each platform up **once**, then every client connects with a click.

- **Admin → Platforms**: a checklist per platform (Meta, Google Ads, LinkedIn, Snapchat, TikTok) with the redirect URI to copy, fields for the app keys (stored encrypted in the database; `.env` still works as a fallback), plus email, Claude and PageSpeed keys. Switches for public sign-up, demo logins and auto-approving shared accounts.
- **Sign-up** (`/signup`, when enabled): a client creates a workspace (brand or agency), then lands in **Get started** (`/welcome`): add companies → connect platforms → put each ad account in a company → dashboard.
- **Invitations**: Admin → Clients → client → *Send invitation*. The person gets an email (or you copy the link) to set a password, valid 7 days, then the same wizard.
- **Share access instead of logging in**: clients give Gildana's Business Manager (Meta), manager account (Google), Business Center (TikTok) or member (LinkedIn/Snapchat) access, then request the account ID. Gildana's own login (connect it on Admin → Platforms; for Meta a Business Manager **system user** token is best, as it never expires) can see it, and an admin approves it in **Access requests**. Approval stops one client pulling in another's account; turn on auto-approve if you prefer.

## Users and roles

| Role | Who | Can do |
|---|---|---|
| Gildana admin | Gildana | Everything: all clients, platform keys, Gildana team, sync health |
| Account manager | Gildana | Only the clients assigned in Admin → Gildana team: their dashboards, settings and users |
| Owner | Client | Everything in their workspace, plus **Team** and **Settings** |
| Manager | Client | Connect ad accounts, companies, sites, reports |
| Viewer | Client | Read-only |

For each manager or viewer, Team → Edit sets **which sections they can open** (Overview, Spend, Performance, Campaigns, Audiences, Google, Websites, Reports, Ad accounts, Companies) and **which ad accounts they see**: all, whole companies (including accounts added later) and/or single ad accounts. Everything they open — reports, campaigns, breakdowns, websites, budgets, share links — follows that grant, and limited users can't reorganise accounts or companies. Under each section, single **features** can be switched off per user (each campaign tab, breakdowns, AI suggestions, creating split tests, pausing ad sets, Sync breakdowns now). Users can be deleted from Admin → Clients → client, Admin → Gildana team, or the client's own Team page. Nobody can delete or demote themselves, a workspace's last owner, or the last Gildana admin. Signing up creates an Owner.

## Meta interests: exact results, suggestions, split tests

Meta reports results per ad set, never per interest inside an ad set that mixes several. So **Audiences → Exact results** shows a number for an interest only when it is exact (an ad set or split-test arm that targets it alone; other platforms' per-segment reports); everything else is listed as "Not measured yet" without numbers. Nothing is estimated.

**Audiences → Suggestions** reads all Meta history (ignoring the date filter) and gives three opinions: rules from the account's own exact results (`src/lib/interest-advice.ts`: Scale / Stop / Test alone / Use here / Test again), Claude, and OpenAI — the AI ones on request, when `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` (+ optional `OPENAI_MODEL`) are set in Admin → Platforms. Ticked suggestions become a **split-test campaign**: one ad set per interest, copied from a chosen ad set, equal budgets, Advantage+ audience off, created paused unless "Start now" is ticked (needs a Meta login connected with split tests). Tests are read automatically (winner / too early / no clear winner); "Pause losing ad sets" is a manual button.

## To-do, audit and automation rules

Every change to a live ad account is a **proposal** first (`Action`, `src/lib/actions-engine.ts`). Once a day the worker runs the **audit** (`src/lib/optimise.ts`: spend without results, clear losers, tired ads, winners held back by budget) and the workspace's **automation rules** (presets Stop Loss, Revive, Surf, Sunsetting, or custom conditions) over its Meta accounts and files what they find under **To-do**. Nothing is changed until a person presses Apply; applied pauses, starts and budget changes (capped at ±20%) keep the previous state and can be undone from History. Applying needs a Meta login connected with split tests.

**Creatives** counts one creative together wherever it runs, ranks headlines, texts, buttons and formats, and flags tiring ads (last 7 delivery days against the ad's own first 7). **Tags** group campaigns; each ad set gets a **funnel stage** (prospecting, re-engagement, retargeting, retention) detected from its audiences and overridable; both filter every report and have their own tables on Performance.

**Audience mixer** (`/audiences/mixer`) builds an ad set's audience from interests, behaviours and custom audiences — any item inside a group, every group required, minus exclusions — shows Meta's reach estimate and launches it as a new ad set copied from a source ad set (paused by default). **Ready-made audiences** (`/audiences/launcher`) creates website-visitor, page / Instagram-engager and video-viewer audiences and lookalikes in a few clicks, and stores per audience which funnel stages exclude it by default. **Ask AI** answers questions about the workspace's own numbers from a data pack built on the server.

**Creative split-test grid** (`/creatives/grid`) turns several headlines, texts, images and buttons into one ad per combination (max 30), copied from a source ad. **Approvals**: a split-test campaign, a mixed audience or an ad grid can be sent to the client as a link (`/a/<token>`, no account) to approve, reject or request changes; approved ones are launched from To-do → Approvals, and Settings can make approval mandatory. **Leads sync** (`/leads-sync`) posts every new lead as signed JSON (`X-Gildana-Signature: sha256=…`, HMAC of the body with the destination's secret) to a public https webhook — a CRM, Zapier/Make, or a Google Sheet through the Apps Script shown on the page — with retries after 2, 10, 30 and 120 minutes. Customer lists (emails / phones) are hashed on the server and uploaded as a Meta custom audience from Ready-made audiences.

**New campaign** (`/campaigns/new`, or "Copy as new campaign" on a campaign page) creates a Meta campaign, ad set and ads: goal (instant-form leads, WhatsApp, Messenger, website leads, traffic, reach, video views, post engagement), page / form / pixel, special ad category, locations (countries, regions, cities with radius), age, gender, detailed targeting (any item in a group, every group required, exclusions), Advantage+ audience and placements, budget and dates, and one or more ads — uploaded image or video, library image, an existing Facebook / Instagram post, or a reused ad — with AI-suggested headlines and texts. Created paused unless "Start now"; can be sent for client approval.

## Filters

Every analysis page (Overview, Spend, Performance, Campaigns, Audiences, Google Search) filters by company, platform, ad accounts, date range and **campaigns, ad sets or ads** (`?camp=` / `?set=` / `?ad=`). Meta breakdowns are stored per ad set and per campaign; an ad filter shows its ad set's breakdown.

## Currencies

Each workspace picks a **reporting currency** (Settings). Overview, spend, performance and reports add every ad account up in it, converted at daily exchange rates the worker fetches (`FX_RATES_URL`, default open.er-api.com; built-in rates are used until the first fetch). **Campaign pages** show each ad account's real currency — exactly what the platform charged — or the converted amounts; the default is a workspace setting and anyone can switch on the page.

## Passwords

- **Forgot password** on the sign-in page emails a one-time link (valid 1 hour). It needs `SMTP_URL` in `.env`, e.g. `smtp://you%40gildana.net:PASSWORD@smtp.hostinger.com:587` (URL-encode `@` in the username as `%40`), and `MAIL_FROM`. Without it, the page tells people to ask an admin. `SMTP_URL=log://` prints the emails to the log, for testing.
- **My account** (click your email in the sidebar): change your password, name and language.
- **Admin → Clients → client**: set a user's password, or *Email reset link*.
- **Locked out from the server:** `npm run user:password -- admin@gildana.net 'NewPassword'` (add `--admin` to create an admin), then `pm2 restart insights-web` to clear the sign-in lock.

## Sync

`npm run worker` runs the queue (the `SyncRun` table) with `WORKER_CONCURRENCY` jobs in parallel (default 5; one account never runs two jobs at once).

- **Live refresh:** every account re-pulls today and yesterday every `LIVE_SYNC_MINUTES` (default 15). Ad platforms update their reporting every 15–30 minutes, so this is as current as the data gets.
- **Refresh on open:** when someone opens a report whose accounts are more than 5 minutes old, a live refresh starts at once; the page shows *Live · updated N min ago* and reloads itself when the new numbers land.
- **Full re-sync:** the last 28 days every 6 hours, which picks up late conversions and attribution changes.
- **New accounts:** every connected account syncs at once, with or without a company (unassigned ones report as “Unassigned”); the latest 30 days of every account come first, then history back to `BACKFILL_DAYS` (default 90). Accounts with no delivery in a window are skipped in one cheap call.
- **Sync now** (per account, or for ticked accounts) moves the account to the front of the queue. Failures retry with backoff up to 5 times and show on Admin → Sync health.

## Deploy

`docker compose up -d --build` runs Postgres, the web app (applies migrations on start) and the worker. On a host without Docker: `npm ci && npx prisma migrate deploy && npm run build`, then run `npm start` and `npm run worker` under a process manager (pm2/systemd). The web app alone can run on Vercel or cPanel's Node.js apps, but the worker needs a long-running process.

## Checks

```bash
npm run typecheck && npm test && npm run build
```
