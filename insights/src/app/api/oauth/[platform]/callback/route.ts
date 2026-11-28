import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { publicUrl } from "@/lib/app-url";
import { createConnection } from "@/lib/connect";
import { AGENCY, redirectUri, safeNext, verifyState } from "@/lib/oauth";
import { platformFromSlug } from "@/lib/platforms";
import { canEdit, getViewer } from "@/lib/tenancy";
import { connectorFor } from "@/platforms";

export async function GET(req: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform: slug } = await params;
  const url = new URL(req.url);
  const st = verifyState(url.searchParams.get("state") ?? "");
  const next = safeNext(st?.next, "/connections");
  const back = (q: string) => NextResponse.redirect(publicUrl(`${next}${next.includes("?") ? "&" : "?"}${q}`, req));

  const platform = platformFromSlug(slug);
  const jar = await cookies();
  const nonce = jar.get("gi_oauth")?.value;
  jar.delete("gi_oauth");
  const v = await getViewer();
  const agency = st?.clientId === AGENCY;
  const allowed = !!v && (agency ? v.isAdmin : v.clientId === st?.clientId && canEdit(v));
  if (!platform || !st || st.platform !== platform || st.nonce !== nonce || !allowed) return back("error=invalid-state");
  if (url.searchParams.get("error")) return back(`error=${encodeURIComponent(url.searchParams.get("error_description") ?? url.searchParams.get("error")!)}`);

  const isDemo = url.searchParams.get("demo") === "1";
  const connector = connectorFor(platform, isDemo);
  try {
    const tok = await connector.exchange(url.searchParams.get("code") ?? url.searchParams.get("auth_code") ?? "", redirectUri(slug));
    const accounts = await connector.listAccounts(tok.accessToken);
    return NextResponse.redirect(publicUrl(await createConnection({ platform, isDemo, agency, st, v: v!, tok, accounts, next }), req));
  } catch (e) {
    return back(`error=${encodeURIComponent((e as Error).message.slice(0, 200))}`);
  }
}
