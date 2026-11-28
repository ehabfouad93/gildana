"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createConnection } from "@/lib/connect";
import { db } from "@/lib/db";
import { AGENCY, safeNext, verifyState } from "@/lib/oauth";
import { platformFromSlug } from "@/lib/platforms";
import { canEdit, getViewer } from "@/lib/tenancy";
import { connectorFor } from "@/platforms";
import { checkSchema } from "@/platforms/stackadapt";

export type KeyConnect = { ok: boolean; message: string };

/** Connects a platform that uses an API token instead of a login window (StackAdapt). The token is stored encrypted. */
export async function connectApiKeyAction(_: KeyConnect | null, form: FormData): Promise<KeyConnect> {
  const st = verifyState(String(form.get("state") ?? ""));
  const platform = platformFromSlug(String(form.get("platform") ?? ""));
  const jar = await cookies();
  const v = await getViewer();
  const agency = st?.clientId === AGENCY;
  if (!st || !platform || st.platform !== platform || jar.get("gi_oauth")?.value !== st.nonce || !v || !(agency ? v.isAdmin : v.clientId === st.clientId && canEdit(v)))
    return { ok: false, message: "This page expired — start again from Ad accounts → Connect." };
  const key = String(form.get("key") ?? "").trim();
  let to: string;
  try {
    const connector = connectorFor(platform, false);
    const tok = await connector.exchange(key, "");
    const accounts = await connector.listAccounts(tok.accessToken);
    to = await createConnection({ platform, isDemo: false, agency, st, v, tok, accounts, next: safeNext(st.next, "/connections") });
    if (platform === "STACKADAPT") {
      // Fields this integration relies on that the live API doesn't offer are shown on the connection.
      const { missing } = await checkSchema(tok.accessToken).catch(() => ({ missing: ["schema check failed"] }));
      if (missing.length) {
        const c = await db.adConnection.findFirst({ where: { userId: v.id, platform }, orderBy: { createdAt: "desc" } });
        if (c) await db.adConnection.update({ where: { id: c.id }, data: { lastError: `StackAdapt API differs from what Insights expects (${missing.join(", ")}). Data may be incomplete — tell Gildana.` } });
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message.slice(0, 300) };
  }
  jar.delete("gi_oauth");
  redirect(to);
}
