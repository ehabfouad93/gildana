/**
 * Load test for the website beacon endpoint (no dependencies).
 *
 *   node scripts/load/collect.mjs --url http://localhost:3000 --key demo-site-key-000001 --origin http://localhost:3000 --requests 5000 --concurrency 50
 *
 * Each request is a realistic beacon (a page view + 3 clicks + a leave) from a new
 * visitor. Prints throughput, latency percentiles and status codes.
 */
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const url = arg("url", "http://localhost:3000"), key = arg("key", "demo-site-key-000001"), origin = arg("origin", url);
const total = Number(arg("requests", 2000)), conc = Number(arg("concurrency", 50));
const rand = () => Math.random().toString(36).slice(2, 10);

function beacon() {
  const ts = Date.now(), pv = rand();
  const base = { ts, p: "/demo-site/pricing.html", d: "mobile" };
  return JSON.stringify({ k: key, v: `load-${rand()}`, s: rand(), e: [
    { ...base, t: "pv", pv, ti: "Pricing", r: "https://www.google.com/", vw: 390, vh: 844, dh: 2854, u: { utm_source: "google", utm_medium: "cpc" }, nv: true },
    ...[0, 1, 2].map((i) => ({ ...base, t: "click", xp: 20 + i * 10, y: 400 + i * 120, dw: 390, dh: 2854, sel: `div.card:nth-of-type(${i + 1})`, tx: "Unit" })),
    { ...base, t: "custom", n: "price_view", pr: { project: "Nile Heights" } },
    { ...base, t: "leave", pv, a: 42, sc: 76, dh: 2854 },
  ] });
}

const lat = [], codes = {};
let sent = 0;
const t0 = performance.now();
async function lane() {
  while (sent < total) {
    sent++;
    const s = performance.now();
    try {
      // A different client address per request, like real visitors (the endpoint limits each address to 120 beacons a minute).
      const ip = `10.${(sent >> 16) & 255}.${(sent >> 8) & 255}.${sent & 255}`;
      const r = await fetch(`${url}/api/collect`, { method: "POST", body: beacon(), headers: { "content-type": "text/plain", origin, "x-forwarded-for": ip } });
      codes[r.status] = (codes[r.status] ?? 0) + 1;
    } catch (e) { codes.error = (codes.error ?? 0) + 1; }
    lat.push(performance.now() - s);
  }
}
await Promise.all(Array.from({ length: conc }, lane));
const secs = (performance.now() - t0) / 1000;
lat.sort((a, b) => a - b);
const p = (q) => lat[Math.min(lat.length - 1, Math.floor(q * lat.length))].toFixed(0);
console.log(JSON.stringify({ requests: total, concurrency: conc, seconds: +secs.toFixed(1), perSecond: +(total / secs).toFixed(0), p50ms: +p(0.5), p95ms: +p(0.95), p99ms: +p(0.99), status: codes }));
