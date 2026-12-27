"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import s from "./hero.module.css";

/**
 * The landing page's top: nav and hero, as in the hero-v2 design. The desk on
 * the right plays a short story once — numbers count up, a sticky note lands,
 * a cursor applies the suggested change, a "done" toast and a new-lead ping.
 */

/** The bare Signalytics mark (no tile), outer arcs breathing. */
function Mk({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <g fill="none" strokeLinecap="round" strokeWidth="4.5">
        <path className={s.a1} d="M18.6 18.6 A19 19 0 0 0 18.6 45.4" stroke="#12B76A" />
        <path className={s.a1} d="M45.4 18.6 A19 19 0 0 1 45.4 45.4" stroke="#12B76A" />
        <path d="M24.2 24.2 A11 11 0 0 0 24.2 39.8" stroke="#0E8A50" />
        <path d="M39.8 24.2 A11 11 0 0 1 39.8 39.8" stroke="#0E8A50" />
      </g>
      <rect x="26.4" y="32.5" width="3.4" height="5.5" rx="1.7" fill="#10201A" />
      <rect x="30.3" y="28.8" width="3.4" height="9.2" rx="1.7" fill="#10201A" />
      <rect x="34.2" y="25" width="3.4" height="13" rx="1.7" fill="#12B76A" />
    </svg>
  );
}

const DAYS = [[30, 14, 8, 4], [34, 16, 9, 4], [31, 15, 9, 5], [38, 17, 10, 5], [36, 18, 11, 5], [42, 19, 11, 6], [40, 20, 12, 6], [46, 21, 12, 6], [44, 22, 13, 7], [50, 23, 13, 7], [48, 24, 14, 7], [54, 25, 15, 8]];
const COL = ["#12B76A", "#0E9384", "#2ED3B7", "#3B9EEB"];
const KPIS = [
  { k: "Spend", n: 2.41, f: "m", d: "▲ 12%", down: false },
  { k: "Leads", n: 2914, f: "i", d: "▲ 18%", down: false },
  { k: "Cost / lead", n: 827, f: "egp", d: "▼ 5%", down: true },
  { k: "Revenue", n: 9.8, f: "m", d: "▲ 24%", down: false },
];
const fmt = (v: number, f: string) => (f === "m" ? `${v.toFixed(2).replace(/0$/, "")}M` : f === "egp" ? `${Math.round(v)} EGP` : Math.round(v).toLocaleString("en-US"));

function Counter({ n, f, still }: { n: number; f: string; still: boolean }) {
  const [v, setV] = useState(still ? n : 0);
  useEffect(() => {
    if (still) { setV(n); return; }
    let raf = 0;
    const t0 = performance.now() + 1000, d = 1400;
    const tick = (t: number) => {
      const p = Math.min(1, Math.max(0, (t - t0) / d));
      setV(n * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [n, still]);
  return <>{fmt(v, f)}</>;
}

export function HeroNav() {
  return (
    <header className={`${s.nav} ${s.root} !overflow-visible`}>
      <div className={`${s.wrap} ${s.navIn}`}>
        <a href="#top" className={s.logo} aria-label="Signalytics by Gildana"><Mk /><span><b>Signalytics</b><small>BY GILDANA</small></span></a>
        <nav className={s.links}>
          <a href="#features">Platform</a><a href="#features">AI copilot</a><a href="#agencies">For agencies</a><a href="#how">How it works</a><a href="#faq">FAQ</a>
        </nav>
        <div className={s.navr}>
          <Link href="/login" className={s.si}>Sign in</Link>
          <a href="#join" className={`${s.btn} ${s.sm}`}>Request to join</a>
        </div>
      </div>
    </header>
  );
}

export function Hero() {
  const desk = useRef<HTMLDivElement>(null);
  const act = useRef<HTMLDivElement>(null);
  const apply = useRef<HTMLSpanElement>(null);
  const [still, setStill] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number; on: boolean; click: boolean }>({ x: 600, y: 700, on: false, click: false });
  const [rip, setRip] = useState<{ x: number; y: number; n: number } | null>(null);
  const [applied, setApplied] = useState(false);
  const [toast, setToast] = useState(false);
  const [ping, setPing] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setStill(true); setApplied(true); setToast(true); setPing(true);
      return;
    }
    const ts: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, f: () => void) => ts.push(setTimeout(f, ms));
    at(5600, () => {
      const r = apply.current?.getBoundingClientRect(), d = desk.current?.getBoundingClientRect();
      if (r && d) setCursor({ x: r.left - d.left + r.width * 0.55, y: r.top - d.top + r.height * 0.45, on: true, click: false });
    });
    at(6800, () => {
      const r = apply.current?.getBoundingClientRect(), a = act.current?.getBoundingClientRect();
      if (r && a) setRip({ x: r.left - a.left + r.width * 0.55 - 5, y: r.top - a.top + r.height * 0.5 - 5, n: Date.now() });
      setCursor((c) => ({ ...c, click: true }));
      setApplied(true);
      at(160, () => setCursor((c) => ({ ...c, click: false })));
    });
    at(7200, () => setToast(true));
    at(7700, () => setCursor((c) => ({ ...c, x: 720, y: 700 })));
    at(8200, () => setPing(true));
    at(8900, () => setCursor((c) => ({ ...c, on: false })));
    return () => ts.forEach(clearTimeout);
  }, []);

  return (
    <section id="top" className={s.root}>
      <div className={s.paper} />
      <div className={`${s.wrap} ${s.hero}`}>
        <div>
          <div className={`${s.kicker} ${s.hand} ${s.in}`} style={{ animationDelay: ".15s" }}>
            <svg width="34" height="22" viewBox="0 0 34 22" aria-hidden="true"><path d="M2 14c6-9 14-12 26-6m0 0l-6-5m6 5l-7 3" fill="none" stroke="#0E8A50" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            built by people who run ads every day
          </div>
          <h1 className={s.h1}>
            <span className={s.in} style={{ display: "block", animationDelay: ".3s" }}>Every signal from</span>
            <span className={s.in} style={{ display: "block", animationDelay: ".42s" }}>your marketing.</span>
            <span className={`${s.l2} ${s.in}`} style={{ animationDelay: ".6s" }}>
              <svg className={s.hl} viewBox="0 0 420 34" preserveAspectRatio="none" aria-hidden="true"><path d="M4 22 C80 10 170 26 250 16 S380 12 416 18" fill="none" stroke="#C9F07A" strokeWidth="22" strokeLinecap="round" opacity=".85" /></svg>
              <span>One clear answer.</span>
            </span>
          </h1>
          <p className={`${s.lead} ${s.in}`} style={{ animationDelay: ".8s" }}>
            Meta, Google, TikTok, Snapchat, LinkedIn and programmatic, together with your website, SEO and CRM. Signalytics shows <b>what you spent, what it brought</b>, and <b>what to do on Monday morning</b>.
          </p>
          <div className={`${s.ctas} ${s.in}`} style={{ animationDelay: ".95s" }}>
            <a href="#join" className={s.btn}>Request to join <span className={s.ar}>→</span></a>
            <a href="#features" className={s.btnLine}>See what’s inside</a>
          </div>
          <div className={`${s.humans} ${s.in}`} style={{ animationDelay: "1.1s" }}>
            <div className={s.faces}><i style={{ background: "#0E8A50" }}>G</i><i style={{ background: "#0E9384" }}>✦</i><i style={{ background: "#3B9EEB" }}><Mk size={18} /></i></div>
            <p><b>Set up with you, not handed over empty.</b><br />The Gildana team connects your accounts and replies the same working day.</p>
          </div>
        </div>

        <div className={s.desk} ref={desk} aria-hidden="true">
          <div className={`${s.ping} ${ping ? s.show : ""}`}><i /><b>New lead from Meta</b><span>· “Sea view” ad · just now</span></div>

          <div className={`${s.dash} ${s.in}`} style={{ animationDelay: ".5s" }}>
            <div className={s.dh}><b>Overview</b><span>Last 30 days · EGP</span></div>
            <div className={s.kp}>
              {KPIS.map((x) => <div key={x.k}><small>{x.k}</small><b><Counter n={x.n} f={x.f} still={still} /></b><i className={x.down ? s.down : ""}>{x.d}</i></div>)}
            </div>
            <div className={s.chart}>
              <div className={s.ch}><span>Spend by channel, leads</span>
                <span className={s.lg}>{["Meta", "Google", "TikTok", "LinkedIn"].map((n, i) => <span key={n}><i style={{ background: COL[i] }} />{n}</span>)}<span><i style={{ background: "#10201A", borderRadius: "50%" }} />Leads</span></span>
              </div>
              <div className={s.bars}>
                {DAYS.map((d, i) => (
                  <div key={i} className={s.b} style={{ animationDelay: `${1.3 + i * 0.07}s` }}>
                    {d.map((v, j) => <i key={j} style={{ height: v * 1.35, background: i === 7 && j === 0 ? "#F3B547" : COL[j] }} />)}
                  </div>
                ))}
              </div>
              <svg className={s.line} viewBox="0 0 600 150" preserveAspectRatio="none">
                <path className={s.draw} d="M10 120 C60 112 90 116 130 100 S200 92 240 84 S310 70 350 74 S420 56 460 50 S520 42 556 36" fill="none" stroke="#10201A" strokeWidth="2.5" strokeLinecap="round" />
                <path className={s.proj} d="M556 36 L596 22" fill="none" stroke="#12B76A" strokeWidth="2.5" />
                <circle className={s.dot} cx="350" cy="74" r="5" fill="#F3B547" stroke="#fff" strokeWidth="2" />
              </svg>
            </div>
            <div className={s.mix}>
              <div>Meta<span className={s.t}><i style={{ width: "46%", background: "#12B76A", animationDelay: "1.4s" }} /></span>46%</div>
              <div>Google<span className={s.t}><i style={{ width: "31%", background: "#0E9384", animationDelay: "1.55s" }} /></span>31%</div>
            </div>
          </div>

          <div className={s.note}>
            <p>“Lookalike 3%” eats 22% of the budget at twice your cost per lead. Shall we move it to Real estate?</p>
            <div className={s.by}>— your Gildana analyst</div>
          </div>
          <svg className={s.arrow} viewBox="0 0 140 110"><path d="M128 100 C100 96 60 80 40 56 C28 40 18 26 12 8 M12 8 L6 24 M12 8 L24 18" fill="none" stroke="#0E8A50" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>

          <div className={s.act} ref={act}>
            <div className={s.k}><Mk size={16} />Next best action</div>
            <p>Move <b>30,000 EGP/day</b> from “Lookalike 3%” to “Interest: Real estate”. Expected: <b>about 18% cheaper leads</b>.</p>
            <div className={s.row}><span ref={apply} className={`${s.apply} ${applied ? s.done : ""}`}>{applied ? "Applied ✓" : "Apply change"}</span><span className={s.later}>Remind me Monday</span><span className={s.save}>Your approval</span></div>
            {rip && <span key={rip.n} className={`${s.ripple} ${s.go}`} style={{ left: rip.x, top: rip.y }} />}
          </div>

          <div className={`${s.toast} ${toast ? s.show : ""}`}><span className={s.tk}>✓</span><div>Done. Budget moved.<small>We’ll check the results with you next week.</small></div></div>

          <svg className={`${s.cursor} ${cursor.click ? s.click : ""}`} style={{ left: cursor.x, top: cursor.y, opacity: cursor.on ? 1 : 0 }} viewBox="0 0 24 24"><path d="M4 2l15 9-7 1.5L9 20z" fill="#10201A" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg>
          <div className={s.ex}>Example data</div>
        </div>
      </div>
    </section>
  );
}
