import type { Site } from "@prisma/client";

/**
 * A website is a domain, optionally limited to a path: "example.com" is the
 * whole domain, "example.com/project-x" is only the pages under /project-x
 * (another site can track a different path of the same domain). Worker-safe.
 */

type Scoped = Pick<Site, "domain" | "path">;

/** "https://www.Example.com/Project-X/?a=1" → { domain: "example.com", path: "/Project-X" }. Paths keep their case (servers usually treat it as significant). */
export function parseSiteAddress(input: string): { domain: string; path: string } | null {
  const raw = input.trim().replace(/^https?:\/\//i, "").replace(/[?#].*$/, "");
  const slash = raw.indexOf("/");
  const host = (slash < 0 ? raw : raw.slice(0, slash)).toLowerCase().replace(/^www\./, "");
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(host) || !host.includes(".") && !host.startsWith("localhost")) return null;
  const path = normalisePath(slash < 0 ? "" : raw.slice(slash));
  return path === null ? null : { domain: host, path };
}

/** "" for the whole site, otherwise "/a/b" (leading slash, no trailing slash, no index file). */
export function normalisePath(p: string): string | null {
  let s = p.trim().replace(/\/+/g, "/").replace(/\/(index\.(html?|php))$/i, "").replace(/\/$/, "");
  if (!s || s === "/") return "";
  if (!s.startsWith("/")) s = "/" + s;
  return /^\/[\w\-./%~@+]*$/u.test(s) || /^\/[^\s<>"']*$/.test(s) ? s : null;
}

/** What the user sees: "example.com" or "example.com/project-x". */
export const siteLabel = (s: Scoped) => s.domain + (s.path ?? "");

/** Is this URL path (or full URL) part of the site? */
export function inScope(sitePath: string, urlOrPath: string): boolean {
  if (!sitePath) return true;
  let p = urlOrPath;
  if (/^https?:\/\//i.test(p)) { try { p = new URL(p).pathname; } catch { return false; } }
  try { p = decodeURI(p); } catch { /* keep */ }
  const base = (() => { try { return decodeURI(sitePath); } catch { return sitePath; } })();
  return p === base || p.startsWith(base + "/") || p.startsWith(base + "?") || p === base + "/";
}

/** Where to crawl a site from. The demo site lives inside this app at /demo-site. */
export function siteStart(site: Pick<Site, "domain" | "isDemo"> & { path?: string }): { origin: string; start: string; path: string } {
  if (site.isDemo) {
    const origin = new URL(process.env.APP_URL || "http://localhost:3000").origin;
    return { origin, start: `${origin}/demo-site`, path: "" };
  }
  const path = site.path ?? "";
  // Local development servers don't do https.
  const scheme = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(site.domain) ? "http" : "https";
  return { origin: `${scheme}://${site.domain}`, start: `${scheme}://${site.domain}${path}/`, path };
}
