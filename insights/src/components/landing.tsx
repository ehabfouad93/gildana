import Link from "next/link";
import { Hero, HeroNav } from "./hero/hero";
import { JoinForm } from "@/components/join-form";

/**
 * The public one-page site at / for signed-out visitors: what Signalytics
 * is, what it does, who it is for, and the "Request to join" form.
 */

const PLATFORMS = ["Meta", "Google Ads", "TikTok", "Snapchat", "LinkedIn", "DV360", "StackAdapt"];

const FEATURES = [
  {
    icon: "◧",
    title: "Every ad platform in one view",
    body: "Spend, results, cost per lead and ROAS from Meta, Google, TikTok, Snapchat, LinkedIn and programmatic, converted into one reporting currency and compared with the previous period.",
  },
  {
    icon: "⌕",
    title: "Campaign drill-down",
    body: "From campaign to ad set to ad, with creative previews and breakdowns by age, gender, country, region, device, placement, hour and job title. Leads are shown next to the ad that brought them.",
  },
  {
    icon: "◎",
    title: "Which interests really work",
    body: "Every interest, audience, keyword and placement ranked across all your campaigns, and every number labelled with its source: reported, measured, tested or estimated.",
  },
  {
    icon: "▤",
    title: "Your website, joined to your ads",
    body: "Visitor analytics, click and scroll heatmaps, session recordings and funnels. Ad spend is joined to on-site behaviour by campaign, so you see what each click did next.",
  },
  {
    icon: "✦",
    title: "SEO and AI-search visibility",
    body: "Technical SEO audits with AI page fixes, keyword and competitor gaps, and GEO: whether ChatGPT, Claude, Gemini and Perplexity mention you, plus ready-to-paste llms.txt and structured data.",
  },
  {
    icon: "⇄",
    title: "Customers and real revenue",
    body: "Leads from ads, your CRM and your website in one customer timeline. Attribution, funnel costs and holdout tests show which spend brings buyers, not just clicks.",
  },
  {
    icon: "◈",
    title: "Audiences back to the platforms",
    body: "Build audiences from stages, scores and behaviour, then keep them in sync with Meta, Google, TikTok and DV360, with consent respected and buyers excluded automatically.",
  },
  {
    icon: "✧",
    title: "AI copilot and next steps",
    body: "Ask questions about your data in plain language. Daily audits flag waste, fatigue and budget pacing, and suggest the next best action for each account.",
  },
  {
    icon: "⎙",
    title: "Client reports and approvals",
    body: "Live report links with an optional password and expiry, ready as PDF. Launches and split tests can wait for the client's approval before they go live.",
  },
];

const STEPS = [
  { n: "1", title: "Request to join", body: "Tell us about your business, your platforms and what you want to see. It takes a minute." },
  { n: "2", title: "A short call", body: "We reply the same working day, look at your accounts with you and agree what goes in your dashboard." },
  { n: "3", title: "Connect and go live", body: "Connect your ad accounts and website in a few clicks, or share them with Gildana. Your data starts loading straight away." },
];

const FAQ = [
  {
    q: "Is this for brands or agencies?",
    a: "Both. A brand gets one workspace for its business. An agency adds each brand it manages as a company, gives every client their own reports, and controls exactly what each person on the team can see.",
  },
  {
    q: "Can Signalytics change my campaigns?",
    a: "Not unless you ask it to. Connections are read-only by default. Writing features, such as interest split tests or launching an approved campaign, need a separate permission that you grant on purpose.",
  },
  {
    q: "How do my ad accounts get connected?",
    a: "Either sign in to each platform from the Ad accounts page, or share the accounts with Gildana's business manager and ask for them to be added. Login tokens are encrypted at rest.",
  },
  {
    q: "Who can see my data?",
    a: "Only the people you add. Owners, managers and read-only viewers can each be limited to certain companies, ad accounts and sections. Share links are separate, read-only and can expire.",
  },
  {
    q: "Why a request and not a sign-up button?",
    a: "We set each workspace up with you instead of handing you an empty dashboard: your accounts connected, your companies arranged and your first report ready.",
  },
];

export function Landing({ utm, referrer }: { utm: Record<string, string>; referrer: string }) {
  return (
    <div className="bg-white text-ink">
      <HeroNav />
      <Hero />

      {/* ── Platforms ── */}
      <section className="border-b border-line bg-bg">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-8 gap-y-3 px-4 py-6 text-sm font-medium text-muted sm:px-6">
          <span className="text-xs uppercase tracking-wider">Connects to</span>
          {PLATFORMS.map((p) => <span key={p}>{p}</span>)}
          <span>+ your website, Search Console and CRM</span>
        </div>
      </section>

      {/* ── Problem → answer ── */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
        <div className="grid gap-8 md:grid-cols-2">
          <div className="rounded-2xl border border-line p-6">
            <div className="text-xs font-semibold uppercase tracking-wider text-bad">Without it</div>
            <ul className="mt-3 space-y-2 text-muted">
              <li>• Seven ad managers open in seven tabs</li>
              <li>• A spreadsheet rebuilt by hand every month</li>
              <li>• Different currencies and attribution in every report</li>
              <li>• No idea which leads became buyers</li>
            </ul>
          </div>
          <div className="rounded-2xl border border-accent/40 bg-amber-50/60 p-6">
            <div className="text-xs font-semibold uppercase tracking-wider text-accent">With Signalytics</div>
            <ul className="mt-3 space-y-2">
              <li>• One live view of all spend and results, in your currency</li>
              <li>• Reports that update themselves, shared with a link</li>
              <li>• The ad, the interest and the page behind every lead</li>
              <li>• Revenue and buyers tied back to the campaigns that found them</li>
            </ul>
          </div>
        </div>
      </section>

      {/* ── Features ── */}
      <section id="features" className="scroll-mt-24 bg-bg">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
          <div className="max-w-2xl">
            <div className="text-xs font-semibold uppercase tracking-wider text-accent">What&apos;s inside</div>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight">From the first impression to the final sale</h2>
            <p className="mt-3 text-muted">Ads, website, search and customers usually live in separate tools. Here they share one set of numbers.</p>
          </div>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-2xl border border-line bg-white p-6 shadow-sm">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-forest text-lg text-lime">{f.icon}</div>
                <h3 className="mt-4 font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted">{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Brands / agencies ── */}
      <section id="agencies" className="scroll-mt-24 mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
        <div className="grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl bg-forest p-8 text-white">
            <div className="text-xs font-semibold uppercase tracking-wider text-lime">For brands</div>
            <h3 className="mt-2 text-2xl font-semibold">Know what your marketing really returns</h3>
            <ul className="mt-4 space-y-2 text-forest-ink">
              <li>✓ All channels and your website in one place</li>
              <li>✓ Cost per lead, per buyer and revenue by campaign</li>
              <li>✓ AI that points out waste before the month ends</li>
            </ul>
          </div>
          <div className="rounded-2xl border border-line p-8">
            <div className="text-xs font-semibold uppercase tracking-wider text-accent">For agencies</div>
            <h3 className="mt-2 text-2xl font-semibold">Run every client from one login</h3>
            <ul className="mt-4 space-y-2 text-muted">
              <li>✓ Each brand as a company, with its own reports and logo</li>
              <li>✓ Team access limited by client, company, account and section</li>
              <li>✓ Client approval before anything is launched</li>
            </ul>
          </div>
        </div>
      </section>

      {/* ── How it works ── */}
      <section id="how" className="scroll-mt-24 border-y border-line bg-bg">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 md:py-20">
          <div className="text-xs font-semibold uppercase tracking-wider text-accent">How it works</div>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight">Live in days, set up with you</h2>
          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {STEPS.map((s) => (
              <div key={s.n} className="relative rounded-2xl bg-white p-6 shadow-sm">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-accent font-semibold text-white">{s.n}</div>
                <h3 className="mt-4 font-semibold">{s.title}</h3>
                <p className="mt-2 text-sm text-muted">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Trust ── */}
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="grid gap-6 text-sm sm:grid-cols-3">
          <div><div className="font-semibold">Read-only by default</div><p className="mt-1 text-muted">Nothing in your ad accounts changes unless you grant write access for a feature.</p></div>
          <div><div className="font-semibold">Encrypted logins</div><p className="mt-1 text-muted">Platform tokens are encrypted at rest and never reach the browser.</p></div>
          <div><div className="font-semibold">Your rules for your team</div><p className="mt-1 text-muted">Owners, managers and viewers, each limited to what they need.</p></div>
        </div>
      </section>

      {/* ── FAQ ── */}
      <section id="faq" className="scroll-mt-24 bg-bg">
        <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 md:py-20">
          <h2 className="text-center text-3xl font-semibold tracking-tight">Questions</h2>
          <div className="mt-8 divide-y divide-line rounded-2xl border border-line bg-white">
            {FAQ.map((f) => (
              <details key={f.q} className="group p-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium">
                  {f.q}<span className="text-accent transition group-open:rotate-45">+</span>
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-muted">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* ── Join ── */}
      <section id="join" className="scroll-mt-24 bg-forest text-white">
        <div className="mx-auto grid max-w-6xl items-start gap-10 px-4 py-16 sm:px-6 md:py-24 lg:grid-cols-[0.9fr_1.1fr]">
          <JoinPitch />
          <JoinForm source="landing" utm={utm} referrer={referrer} />
        </div>
      </section>

      <footer className="bg-forest text-slate-400">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 border-t border-white/10 px-4 py-6 text-xs sm:px-6">
          <span>© {new Date().getFullYear()} Signalytics by Gildana</span>
          <span className="flex gap-4"><Link href="/request" className="hover:text-white">Request to join</Link><Link href="/login" className="hover:text-white">Sign in</Link></span>
        </div>
      </footer>
    </div>
  );
}

/** The text beside the form, shared by the landing page and /request. */
export function JoinPitch({ heading = "h2" }: { heading?: "h1" | "h2" }) {
  const H = heading;
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wider text-lime">Request to join</div>
      <H className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Tell us about your business</H>
      <p className="mt-4 text-lg text-forest-ink">
        We open each workspace with you rather than handing over an empty dashboard: your ad accounts connected,
        your companies arranged and your first report ready before you&apos;re on your own.
      </p>
      <ul className="mt-6 space-y-3 text-forest-ink">
        <li className="flex gap-3"><span className="text-lime">✓</span> A reply the same working day</li>
        <li className="flex gap-3"><span className="text-lime">✓</span> Meta, Google, TikTok, Snapchat, LinkedIn and programmatic in one view</li>
        <li className="flex gap-3"><span className="text-lime">✓</span> Website analytics, SEO and AI-search visibility included</li>
        <li className="flex gap-3"><span className="text-lime">✓</span> Read-only access by default: nothing changes in your accounts</li>
      </ul>
    </div>
  );
}
