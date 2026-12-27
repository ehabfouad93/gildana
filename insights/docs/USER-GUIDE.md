# Gildana Insights — user guide

How to use every section of the app, then two step-by-step recipes: **building a matched audience and sending it to the ad platforms**, and **running programmatic campaigns (DV360 / StackAdapt)**.

Rule that applies everywhere: **the app suggests, a person approves.** Nothing changes in a live ad account until someone presses *Apply* (To-do) or *Create* (new campaigns are always created paused).

---

## 0. First set-up (once per workspace)

1. **Ad accounts** → connect Meta, Google Ads, TikTok, Snapchat, LinkedIn, DV360, StackAdapt. The platform lists every account your login can reach; nothing is ticked at first — **tick only the accounts you want**, then save. Change it any time with **Choose accounts** on the login (unticking removes that account and its synced numbers from the dashboard; nothing changes on the platform). The first sync loads ~60 days; after that the worker refreshes every few minutes.
2. **Companies** → one company per brand/developer you manage. Assign each ad account to its company and set monthly budgets. Everything in the app can then be filtered per company.
3. **Settings** → reporting currency, workspace logo, language.
4. **Team** → invite people. Each person gets a role (owner / manager / viewer), the sections they can see, the companies they can see, and individual features (e.g. "See phone numbers and emails").
5. **Websites** → add each site — a whole domain (`example.com`) or one section of it (`example.com/project-x`, e.g. a project's pages) — and paste the one-line tracking script in the site's `<head>`. A section only counts its own pages, so the script can sit in the shared site template. Optional: call `gildana("identify", {...})` after a form submit and `gildana("consent", {...})` from your cookie banner.
6. **Customers → CRM & conversions** → connect Revenect (or another CRM) by webhook, or import a CSV of its history.
7. **Customers → Projects** → add your projects (name, aliases such as "porto sokhna, بورتو السخنة", price range) so leads, visits and CRM records are tagged by project.

---

## 1. The sections

### Overview
One screen for the period: spend, leads, cost per lead, conversions, ROAS, per platform and per company, with the trend versus the previous period. Start here every morning.

### To-do
Suggestions waiting for approval: the daily **audit** (spend without results, clear losers, tired ads, winners limited by budget), your **automation rules**, programmatic pause/resume suggestions, and launches waiting for client approval.
- **Apply** carries out the change in the ad account; **History** keeps the previous state so you can **Undo**.
- **Rules** (To-do → Rules): presets *Stop loss*, *Revive*, *Surf*, *Sunsetting*, or your own conditions. Rules only file suggestions; they never change accounts by themselves.

### Spend
Where the money went: per platform, account, company and day, against each company's budget, in the workspace currency (converted at daily rates).

### Performance
All metrics with filters (company, platform, account, campaign/ad set/ad, funnel stage, date range): KPI tiles, trend chart, audience breakdown (age, gender, country, placement…), per account, per funnel stage, per tag.

### Campaigns
Every campaign from every platform in one table. Open one for its ad sets, ads & creatives, breakdowns, targeting, leads, keywords / search terms (Google) and placements. **Tags** let you group campaigns (e.g. "Launch", "Always-on"). **New campaign** builds a Meta campaign (created paused).

### Creatives
- **Creatives**: every ad's creative with its results, best first. Spot tired ads (frequency up, CTR down).
- **Grid**: make a split test of creative variations (headlines × images × texts).
- **Library**: approved assets (images, videos, copy, WhatsApp messages) with the funnel stage they are for. Journeys, next-best-actions and new programmatic campaigns pick from here.

### Audiences (Meta targeting)
Which interests and audiences actually work, using exact results where the platform gives them and estimates where it doesn't. **Split test** a multi-interest ad set into one ad set per interest; **Mixer** and **Launcher** build ready-made and lookalike audiences on Meta.

### Customers — one profile per person
Ad leads, website visitors, CRM contacts and WhatsApp conversations are joined into one profile (Customer 360) by phone, email, CRM id or lead id — never by IP address or "looks similar".
- **People**: the list, searchable, sortable by "most likely to buy". Open a person for the timeline (ads → visits → WhatsApp → CRM stages), project interest, scores, next-step prediction and consent.
- **Next actions**: who to call or message today and with which approved content.
- **Audiences**: rule-based segments synced to the ad platforms (see recipe A).
- **Journeys**: ready-made paths — *Project funnel* (Awareness → Project interest → Unit interest → Pricing interest → High intent), *Missed meeting → re-book*, and *Owners: referral and upsell*. Each step is an audience with its message, suggested creative and weekly frequency; people move forward as they act and leave the journey when they book, buy or are lost. Activating a journey syncs each step to the chosen ad account.
- **WhatsApp**: response times and conversation outcomes (from Revenect).
- **CRM & conversions**: CRM connection, the stage → outcome mapping, and **Send outcomes back to the ad platforms** (Meta Conversions API, Google enhanced conversions for leads, TikTok Events API) so the platforms optimise for qualified leads and buyers instead of form fills.
- **Import**: CSV of CRM history.
- **Identity review**: possible duplicates the app was not sure enough to merge on its own. *Merge* or *Keep apart*; every merge can be undone.
- **Projects**: see set-up step 7.

### Revenue
What the ads really earned: the funnel (lead → qualified → meeting → reservation → sale) with the cost of each step, and the money credited to each platform/campaign under four models (last touch, first touch, linear, position-based 40/20/40).
- Numbers here are **attributed**, not proven. To measure what ads really *caused*, use **Incrementality experiments**: a random holdout of an audience is kept out of the ads and compared with the rest (lift with a confidence range).
- **Prediction models**: models trained on your own history (qualified, meeting, attends, reserves, buys within 90 days). A model is only put in use when it has enough data and beats the simple estimate; the page says why if not.

### Programmatic
DV360 and StackAdapt campaigns and line items with spend, CPM, CTR, conversions, video completes and flight pacing (see recipe B).

### Google Search
Keyword, search-term and placement performance across every Google Ads account: which keywords and search terms bring leads, which waste money (add them as negatives), which placements to exclude.

### Websites
Per site: analytics (visits, sources, pages, events, funnels), heatmaps (click, scroll), sessions and recordings, SEO crawl and audit, GEO (how AI answer engines see the site).

**Drill down — everything is clickable:**
- **Click a name** (a channel such as *Paid social*, a source, campaign, country, device, landing page) → the whole Analytics section is limited to that traffic: its own totals, trend, sources/campaigns, landing pages, pages, events and funnel. Click another name inside it to narrow further (e.g. *Paid social* → *facebook*); remove a condition with ✕ or *Show all traffic*.
- **Click a number** (Users, Sessions, Engaged, Bounce, Conversions — in tables and in the top cards) → **Sessions**: the list of exactly those visits (e.g. the 369 engaged visits from Paid social / facebook), with filters for engaged, bounced, converted, new/returning, with replay, rage or dead clicks.
- **Pages tab**: click a page for its heatmap, its *Sessions* for the visits that viewed it, its *Entrances* to analyse the traffic that landed on it. **Events tab**: click an event to see who did it.
- **Open a session** → its journey in order (every page with time and scroll, every click, form step and conversion), a replay when one was recorded, and a link to the **customer profile** when the visitor is known.

### SEO (per website)
Run a crawl (it re-runs **weekly** by itself; untick "Re-crawl weekly" to stop). Tabs:
- **Issues** — every problem grouped and ranked (errors → warnings → notices), with **new / fixed since the last crawl**. Includes broken links (inside the site and to other sites), redirect chains, pages missing from or wrongly listed in the sitemap, near-duplicate pages, broken structured data, hreflang mistakes, pages buried more than 3 clicks deep and insecure resources.
- **Pages & AI fixes** — the pages to fix first. **Suggest fixes with AI** writes a new title, meta description, H1, opening answer and FAQ (plus its structured data) from the page's own content; copy what you like and check the facts.
- **Keyword opportunities** (needs Search Console) — searches you're close to the top for (positions 4–20) with the extra clicks you'd get at #3; pages that rank but aren't clicked (fix the title/description); two of your pages competing for the same search; pages losing clicks.
- **Competitors** — add up to 3 competitor sites; they're crawled with your weekly crawl and compared side by side (SEO health, AI readiness, content depth, structured data, speed).
- **Sitemap & robots.txt** — generated files to download and upload to the site. For robots.txt choose whether AI assistants may search the site (keep **Allow** to be cited in ChatGPT/Claude/Perplexity answers) and whether AI training bots may read it.
- **Search Console** — queries and pages with clicks, impressions, CTR and position.

### GEO — AI search (per website)
- **Audit & review** — can AI assistants reach, understand and trust the site; a Claude review with priorities.
- **Pages** — an AI-readiness score for every page and what to add (a direct answer at the top, questions with answers, facts, structure, schema, freshness).
- **Ready-to-paste fixes** — llms.txt, Organization / LocalBusiness and WebSite structured data, and FAQ structured data per page, built from the site's own content.
- **AI visibility** — the buyer questions you track are asked weekly in **Claude, ChatGPT, Perplexity and Gemini** (each needs its key in Admin → Platforms; **Test engines** checks them). You see whether the brand is named, its rank, whether the site is cited, which sources and competitors appear, **share of voice** per engine and a weekly trend. **Suggested questions** come from the audit and Search Console — click Track.
- **AI bot visits** — upload the web server's access log (or send it daily with the API command shown) to see which AI crawlers read the site, how often, which pages, and how many got errors.

### Reports
Build a report (accounts, campaign, rolling or fixed dates), download it, or create a **share link** for a client (read-only, can be revoked).

### Ask AI
Ask questions in plain words about your own connected data ("which project had the cheapest qualified lead last month?"). Answers cite the numbers they used; suggestions it makes go to To-do, never straight into the accounts.

---

## Recipe A — build a matched audience and send it to the ad platforms

**What "matched" means here:** the app sends the platform the hashed (SHA-256) phone numbers and emails of the people in your audience. The platform matches them to its users. The app shows *"Sent N people (hashed)"* and shows a **matched** number only when the platform reports one — it never guesses it.

### Before you start
- The people must exist as profiles: ad leads are turned into profiles automatically; CRM contacts arrive by webhook/CSV; website visitors become known when they `identify` (fill a form).
- **Customers → Audiences → "Who is sent to ad platforms"** (owner): choose
  - *Leads and CRM contacts, unless they said no* (default), or
  - *Only people with recorded ads consent* (strict).
  People without a phone or email, or without the required consent, are skipped and counted in the sync history.

### Steps
1. **Customers → Audiences → New audience.** Start from a template or from empty. Useful templates:
   - *High intent for a project* — project interest + payment-plan/pricing pages + 2 visits in 7 days + intent score ≥ 60 + no reservation.
   - *Pricing interest, no meeting yet*, *Website engaged, not a lead yet*, *New leads (last 7 days)*, *Cold leads (30–90 days quiet)*, *Missed their meeting*.
   - Suppression lists: *Meeting booked*, *Purchasers* — use these as **exclusions**.
2. **Build the rules.** Combine conditions with **AND / OR / NOT** groups. Conditions you can use:
   - *Did something* (an event, at least/at most N times, in the last N days, between dates, or never),
   - *Website visits*, *Funnel stage*, *Project interest*, *Came from* (platform / campaign), *First / last seen*, *City*, *Budget*,
   - *Score* (purchase intent, value, identity confidence, next-step probability), *Model probability* (e.g. "likely to buy ≥ 40 %"),
   - *Consent*, *Contact details* (has phone / email), *Another audience* (in / not in).
   The size updates live while you edit.
3. **Create audience.** It is re-evaluated every 15 minutes (and a minute after CRM changes): people who now match **enter**, people who no longer match **leave**.
4. **Ad platforms → Sync to →** pick the ad account (Meta, Google Ads, TikTok, DV360) → **Sync**. The app creates the customer list in that account and keeps it in step: entries are added, leavers / people who withdraw consent / deleted people are removed.
5. **Check the result** on the same card: *Sent N people (hashed)*, the platform's match count when it reports one, and **Sync history** (+added / −removed / skipped without consent / skipped without phone or email).
6. **Use it in campaigns:**
   - Meta: **Create a campaign for it →** opens the campaign wizard with the audience included. Or choose it in any ad set as include/exclude.
   - Google / TikTok / DV360: the list appears in the platform's audience manager under the audience's name — add it to campaigns / ad groups / line items there, or (DV360) pick it in **Programmatic → New programmatic campaign**.
   - Always add the suppression audiences (*Meeting booked*, *Purchasers*) as exclusions on lead-gen campaigns.
7. **Close the loop:** in **CRM & conversions → Send outcomes back**, map *Qualified / Meeting booked / Meeting attended / Reservation / Purchase* to the event names the platform expects and enter the Meta pixel / dataset id, Google conversion action, or TikTok event source id. The platforms then learn which audiences produce buyers.
8. **Measure:** to know whether the audience really adds sales, run an **Incrementality experiment** on it (Revenue → Incrementality experiments): a holdout share is left out of the sync, and the lift is computed after enough people.

Platform notes: Meta needs roughly 100+ matched people before a list delivers well; Google Customer Match requires the account to be eligible for Customer Match; phone numbers are normalised to international format automatically.

---

## Recipe B — programmatic campaigns (DV360 and StackAdapt)

The app does **not** buy media itself; it works through the DSPs' official APIs. Budgets stay with the insertion order in the DSP.

### Connect (once)
- **DV360:** Ad accounts → *Display & Video 360* → Google sign-in with a user who has access to the DV360 partner/advertisers. (Admin prerequisite: in the Google Cloud project used for Google Ads, enable *Display & Video 360 API* and *DoubleClick Bid Manager API* and add the redirect `{APP_URL}/api/oauth/dv360/callback`.) Pick the advertisers to include.
- **StackAdapt:** Ad accounts → *StackAdapt* → paste the API token from StackAdapt. The app checks the API first and tells you if anything doesn't match.

Data then syncs like any ad account: campaigns → insertion orders / line items → creatives, daily spend, impressions, clicks, conversions, video completes. DV360 reports come from Bid Manager, so they arrive with a few hours' delay and only on the full sync runs.

### Watch
**Programmatic** page: one card per advertiser with each campaign / line item — status, spend, CPM, CTR, conversions, video completes and **pacing** (spend so far versus the flight). Programmatic spend and results also appear in Overview, Spend, Performance, Revenue and Reports; website visits from DSP clicks are credited via `dclid` (DV360), `sapid` and `utm_source=stackadapt` (StackAdapt) under the **Display** channel.

### Pause / resume
On a line item or campaign, **Suggest pause** (or resume) → the suggestion goes to **To-do** → a person presses **Apply** → the app changes it in DV360 / StackAdapt and keeps History. Budget changes are made in the DSP.

### Create a DV360 campaign
**Programmatic → New programmatic campaign**:
1. *Advertiser*, *Name*, *Goal* (awareness, website traffic, conversions).
2. *Total budget*, *Start*, *End*, *CPM bid*.
3. *Audience (synced to DV360)*: pick a Customers audience — it is synced to DV360 as a Customer Match list (recipe A) and targeted. *Exclude*: e.g. *Purchasers*.
4. *Creatives*: tick approved DV360 creatives from the Creative library.
5. **Create** → the campaign is created **paused**, the insertion order and line item as **drafts**. Review them in DV360 (inventory, brand safety, frequency caps) and activate them there or via a resume suggestion.

StackAdapt today: reporting and pause/resume. Creating StackAdapt campaigns and uploading customer lists to StackAdapt are not available yet — do those in StackAdapt.

### Good practice
- Run awareness / video on DV360 or StackAdapt and retarget the engaged people (website visitors, video completers) on Meta/Google with a Customers audience.
- Exclude *Purchasers* and *Meeting booked* everywhere.
- Judge programmatic by **Revenue** (assisted and attributed outcomes) and by **experiments**, not by click-through rate alone.

---

## Who can do what (short)
- **Owner**: everything, including team, API keys, consent mode, conversion settings.
- **Manager**: day-to-day work in the sections they were given; applying changes needs the "Apply and undo changes" feature.
- **Viewer**: read-only.
- Phone numbers and emails are visible only with "See phone numbers and emails".

## Help
Admin → Health shows syncs, queues and which data stores are active. Problems with a connection show on Ad accounts with the platform's own error message.
