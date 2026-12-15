/** Fetches one page for the SEO/GEO crawlers, following up to 5 redirects by hand so they can be reported. */
export const CRAWLER_UA = "Mozilla/5.0 (compatible; GildanaInsightsBot/1.0; +https://gildana.net/bot)";

export async function fetchPage(url: string, timeoutMs = 15_000, method: "GET" | "HEAD" = "GET") {
  const started = Date.now();
  let current = url;
  let redirectTo = "";
  let hops = 0;
  for (let hop = 0; hop < 5; hop++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(current, { method, redirect: "manual", signal: ctrl.signal, headers: { "user-agent": CRAWLER_UA, accept: "text/html,*/*" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location")!, current).toString();
        if (!redirectTo) redirectTo = current;
        hops++;
        continue;
      }
      const ctype = res.headers.get("content-type") ?? "";
      const body = method === "GET" && /html|xml|text/.test(ctype) ? await res.text() : "";
      if (method === "HEAD") await res.body?.cancel().catch(() => {});
      return { url, finalUrl: current, status: res.status, redirectTo, hops, html: body, ctype, ms: Date.now() - started, bytes: body.length, headers: res.headers };
    } catch (e) {
      const code = ((e as Error & { cause?: { code?: string } }).cause?.code) ?? "";
      return { url, finalUrl: current, status: 0, redirectTo, hops, html: "", ctype: "", ms: Date.now() - started, bytes: 0, headers: new Headers(), error: `${(e as Error).message}${code ? ` (${code})` : ""}` };
    } finally {
      clearTimeout(t);
    }
  }
  return { url, finalUrl: current, status: 310, redirectTo, hops, html: "", ctype: "", ms: Date.now() - started, bytes: 0, headers: new Headers(), error: "Too many redirects" };
}

export async function fetchText(url: string): Promise<{ status: number; text: string }> {
  const r = await fetchPage(url, 10_000);
  return { status: r.status, text: r.html };
}

/**
 * Status of an outgoing link: HEAD first, GET when the server doesn't do HEAD.
 * -1 = the domain doesn't exist (DNS), 0 = no answer (timeout, firewall — not counted as broken).
 */
export async function linkStatus(url: string): Promise<number> {
  const h = await fetchPage(url, 8_000, "HEAD");
  const r = h.status === 405 || h.status === 501 || h.status === 403 ? await fetchPage(url, 10_000, "GET") : h;
  if (r.status === 0 && /ENOTFOUND|EAI_AGAIN/.test(r.error ?? "")) return /ENOTFOUND/.test(r.error ?? "") ? -1 : 0;
  return r.status;
}
