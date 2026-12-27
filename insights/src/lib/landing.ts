import "server-only";
import { headers } from "next/headers";

/** utm_source / utm_medium / utm_campaign from the link, kept with the request. */
export function utmFrom(q: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign"]) {
    const v = q[k];
    const s = (Array.isArray(v) ? v[0] : v) ?? "";
    if (s) out[k] = s.slice(0, 100);
  }
  return out;
}

/** The site the visitor came from, when it isn't this one. */
export async function externalReferrer(): Promise<string> {
  const h = await headers();
  const ref = h.get("referer") ?? "";
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  try { return ref && new URL(ref).host !== host ? ref.slice(0, 255) : ""; } catch { return ""; }
}
