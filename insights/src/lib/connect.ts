import "server-only";
import type { Platform } from "@prisma/client";
import { refreshClaimVisibility } from "@/lib/claims";
import { db } from "@/lib/db";
import { autoAssign, enqueueInitialSync } from "@/lib/jobs";
import { encrypt } from "@/lib/crypto";
import type { OAuthState } from "@/lib/oauth";
import type { Viewer } from "@/lib/tenancy";
import type { RemoteAccount, TokenSet } from "@/platforms/types";

/**
 * Stores a new login (OAuth or API key) with its accounts and says where to go
 * next: agency logins keep everything; users limited to some companies keep the
 * accounts picked in the platform's window; everyone else chooses accounts.
 */
export async function createConnection(o: { platform: Platform; isDemo: boolean; agency: boolean; st: OAuthState; v: Viewer; tok: TokenSet; accounts: RemoteAccount[]; next: string }): Promise<string> {
  const { platform, isDemo, agency, st, v, tok, accounts, next } = o;
  const conn = await db.adConnection.create({
    data: {
      clientId: agency ? null : st.clientId, isAgency: agency, userId: v.id, platform, isDemo,
      label: agency ? `Gildana · ${tok.label ?? platform}` : tok.label ?? "", externalUser: tok.externalUser ?? "",
      tokenEnc: isDemo ? null : encrypt(tok.accessToken), refreshEnc: tok.refreshToken ? encrypt(tok.refreshToken) : null,
      expiresAt: tok.expiresAt ?? null, scopes: tok.scopes ?? "",
    },
  });
  const row = (a: RemoteAccount) => ({ connectionId: conn.id, platform, externalId: a.externalId, parentId: a.parentId ?? "", name: a.name, currency: a.currency, timezone: a.timezone });
  const sep = next.includes("?") ? "&" : "?";
  if (agency) {
    // Gildana's shared login keeps every account it can reach, for clients' share requests.
    await db.adAccount.createMany({ skipDuplicates: true, data: accounts.map(row) });
    await refreshClaimVisibility(platform);
    return `${next}${sep}connected=${conn.id}`;
  }
  if (v.access) {
    // Users limited to some companies don't see the chooser: keep the accounts picked in the platform's window.
    await db.adAccount.createMany({ skipDuplicates: true, data: accounts.filter((a) => (a.source ?? "chosen") === "chosen").map(row) });
    const created = await db.adAccount.findMany({ where: { connectionId: conn.id }, select: { id: true } });
    await autoAssign(st.clientId, created.map((a) => a.id), v.access.companyIds);
    for (const a of created) await enqueueInitialSync(a.id);
    return `${next}${sep}connected=${conn.id}`;
  }
  return `/connections/choose?conn=${conn.id}&new=1&next=${encodeURIComponent(next)}`;
}
