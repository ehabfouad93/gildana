import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { connectorFor } from "@/platforms";
import { WRITE_SCOPE } from "@/platforms/meta";
import { RateLimitError } from "@/platforms/types";
import { freshToken } from "@/worker/sync";
import { holdoutsOf, isHeldOut } from "@/modules/revenue/experiments";
import { activatorFor, tiktokCreateWith, SUPPORTED, type DestCtx, type People } from "./adapters";

/**
 * Keeps destinations equal to their audience: people who entered are added,
 * people who left (or withdrew consent, or were deleted) are removed using the
 * hashes stored when they were sent. Worker-safe.
 */

export type ConsentMode = "leads_ok" | "strict";

/**
 * Whether a person may be sent to an ad platform. "strict": only with recorded consent
 * for the purpose. "leads_ok": anyone who gave their details through an ad lead form,
 * the CRM or the API, unless they said no; website-only people need recorded consent.
 */
export function mayActivate(mode: ConsentMode, latest: string | undefined, sources: string[]): boolean {
  if (latest === "denied") return false;
  if (latest === "granted") return true;
  if (mode === "strict") return false;
  return sources.some((s) => s && s !== "website");
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export async function addDestination(clientId: string, audienceId: string, accountId: string, userId: string | null) {
  const [a, acc] = await Promise.all([
    db.audience.findFirst({ where: { id: audienceId, clientId } }),
    db.adAccount.findFirst({ where: { id: accountId, connection: { clientId } }, include: { connection: true } }),
  ]);
  if (!a || !acc) throw new Error("Audience or ad account not found.");
  if (!SUPPORTED.includes(acc.platform)) throw new Error(`${acc.platform} customer lists aren't supported — use Meta, Google, TikTok or DV360.`);
  if (!acc.connection.isDemo) activatorFor(acc.platform, false); // throws with the reason when a platform can't take lists yet
  if (acc.platform === "META" && !acc.connection.isDemo && !acc.connection.scopes.split(",").includes(WRITE_SCOPE)) throw new Error("This Meta login can only read. Reconnect it with “Connect with split tests” on the Ad accounts page.");
  return db.audienceDestination.upsert({
    where: { audienceId_accountId: { audienceId, accountId } },
    update: { status: "pending", nextSyncAt: new Date(), attempts: 0, lastError: "" },
    create: { audienceId, accountId, platform: acc.platform, name: `Gildana · ${a.name}`.slice(0, 120), createdById: userId },
  });
}

export async function syncDestination(destinationId: string): Promise<{ added: number; removed: number } | null> {
  const d = await db.audienceDestination.findUnique({
    where: { id: destinationId },
    include: { audience: { include: { client: { select: { activationConsent: true } } } }, account: { include: { connection: true } } },
  });
  if (!d || d.status === "paused") return null;
  const batch = await db.audienceSyncBatch.create({ data: { destinationId: d.id, status: "running" } });
  try {
    const conn = d.account.connection;
    const ctx: DestCtx = {
      token: conn.isDemo ? "" : await freshToken(conn, connectorFor(d.account.platform, conn.isDemo)),
      accountExternalId: d.account.externalId, parentId: d.account.parentId, demo: conn.isDemo,
    };
    const act = activatorFor(d.platform, conn.isDemo);

    // Who should be there.
    const members = await db.audienceMember.findMany({
      where: { audienceId: d.audienceId, leftAt: null },
      select: { customer: { select: { id: true, identifiers: { select: { type: true, valueEnc: true, source: true } }, consents: { where: { purpose: d.audience.consentPurpose }, orderBy: { at: "desc" }, take: 1, select: { status: true } } } } },
    });
    let noConsent = 0, noContact = 0, heldOut = 0;
    const desired = new Map<string, { phones: string[]; emails: string[] }>();
    const holdouts = await holdoutsOf(d.audienceId);
    for (const { customer: c } of members) {
      // A running experiment's holdout group is never sent — that's what makes its lift measurable.
      if (holdouts.length && isHeldOut(c.id, holdouts)) { heldOut++; continue; }
      if (!mayActivate(d.audience.client.activationConsent as ConsentMode, c.consents[0]?.status, c.identifiers.map((i) => i.source))) { noConsent++; continue; }
      const val = (t: string) => c.identifiers.filter((i) => i.type === t && i.valueEnc).map((i) => decrypt(i.valueEnc!));
      const phones = [...new Set([...val("phone"), ...val("whatsapp_id")])].map((v) => act.hash("phone", v));
      const emails = val("email").map((v) => act.hash("email", v));
      if (!phones.length && !emails.length) { noContact++; continue; }
      desired.set(c.id, { phones: [...new Set(phones)], emails });
    }

    // What was sent before.
    const sent = new Map((await db.destinationMember.findMany({ where: { destinationId: d.id } })).map((m) => [m.customerId, m]));
    const add: People = { phones: [], emails: [] }, remove: People = { phones: [], emails: [] };
    const upserts: { customerId: string; phoneHashes: string[]; emailHashes: string[] }[] = [];
    for (const [id, h] of desired) {
      const s = sent.get(id);
      if (s && sameSet(s.phoneHashes, h.phones) && sameSet(s.emailHashes, h.emails)) continue;
      add.phones.push(...h.phones.filter((x) => !s?.phoneHashes.includes(x)));
      add.emails.push(...h.emails.filter((x) => !s?.emailHashes.includes(x)));
      upserts.push({ customerId: id, phoneHashes: h.phones, emailHashes: h.emails });
    }
    const gone = [...sent.values()].filter((s) => !desired.has(s.customerId));
    for (const g of gone) { remove.phones.push(...g.phoneHashes); remove.emails.push(...g.emailHashes); }

    let externalId = d.externalId;
    const responses: unknown[] = [];
    if (!externalId) {
      if ((d.platform === "TIKTOK" || act.createWith) && !conn.isDemo) {
        if (!add.phones.length && !add.emails.length) throw new Error("Nobody can be sent yet (no members with a phone or email and consent).");
        externalId = act.createWith ? await act.createWith(ctx, d.name, add) : await tiktokCreateWith(ctx, d.name, add);
        add.phones = []; add.emails = [];
      } else externalId = await act.create(ctx, d.name, "Synced from Gildana Insights customer audience");
      await db.audienceDestination.update({ where: { id: d.id }, data: { externalId } });
    }
    if (add.phones.length || add.emails.length) responses.push(await act.add(ctx, externalId, add));
    if (remove.phones.length || remove.emails.length) responses.push(await act.remove(ctx, externalId, remove));

    await db.$transaction([
      ...upserts.map((u) => db.destinationMember.upsert({ where: { destinationId_customerId: { destinationId: d.id, customerId: u.customerId } }, update: { phoneHashes: u.phoneHashes, emailHashes: u.emailHashes }, create: { destinationId: d.id, ...u } })),
      db.destinationMember.deleteMany({ where: { destinationId: d.id, customerId: { in: gone.map((g) => g.customerId) } } }),
    ]);
    const size = await act.size(ctx, externalId).catch((e) => ({ low: null, high: null, note: `Couldn't read the size: ${(e as Error).message}`.slice(0, 300) }));
    const total = await db.destinationMember.count({ where: { destinationId: d.id } });
    await db.audienceDestination.update({
      where: { id: d.id },
      data: { status: "ok", sentCount: total, matchedLow: size.low, matchedHigh: size.high, matchNote: size.note, lastSyncAt: new Date(), nextSyncAt: new Date(Date.now() + 30 * 60_000), attempts: 0, lastError: "" },
    });
    await db.audienceSyncBatch.update({
      where: { id: batch.id },
      data: { status: "ok", added: upserts.length, removed: gone.length, identifiers: add.phones.length + add.emails.length + remove.phones.length + remove.emails.length, skippedNoConsent: noConsent, skippedNoContact: noContact, skippedHoldout: heldOut, response: JSON.parse(JSON.stringify(responses).slice(0, 20_000) || "null") as Prisma.InputJsonValue, finishedAt: new Date() },
    }).catch(async () => db.audienceSyncBatch.update({ where: { id: batch.id }, data: { status: "ok", added: upserts.length, removed: gone.length, skippedNoConsent: noConsent, skippedNoContact: noContact, skippedHoldout: heldOut, finishedAt: new Date() } }));
    return { added: upserts.length, removed: gone.length };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    const wait = e instanceof RateLimitError ? e.waitMs : Math.min(6 * 60, 5 * 2 ** d.attempts) * 60_000;
    await db.audienceDestination.update({ where: { id: d.id }, data: { status: "error", lastError: msg, attempts: { increment: 1 }, nextSyncAt: new Date(Date.now() + wait) } });
    await db.audienceSyncBatch.update({ where: { id: batch.id }, data: { status: "error", error: msg, finishedAt: new Date() } });
    return null;
  }
}

/** Worker: destinations due for a sync (new, after an audience change, or retrying). */
export async function syncDue(budgetMs = 20_000): Promise<number> {
  const started = Date.now();
  const due = await db.audienceDestination.findMany({ where: { status: { not: "paused" }, nextSyncAt: { lte: new Date() }, audience: { status: "active" } }, orderBy: { nextSyncAt: "asc" }, take: 20, select: { id: true } });
  let n = 0;
  for (const d of due) {
    if (Date.now() - started > budgetMs) break;
    await syncDestination(d.id);
    n++;
  }
  return n;
}
