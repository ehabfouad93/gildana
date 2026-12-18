"use server";

import bcrypt from "bcryptjs";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { randomToken } from "@/lib/crypto";
import { clientIp, isJoinStatus, JOIN_PER_IP_PER_HOUR, joinSummary, parseJoinForm } from "@/lib/join-request";
import { mailEnabled, sendMail } from "@/lib/mail";
import { createResetToken } from "@/lib/password-reset";
import { PLATFORM_META } from "@/lib/platforms";
import { loadSettings } from "@/lib/settings";
import { requireAdmin } from "@/lib/tenancy";
import type { Platform } from "@prisma/client";

export type JoinState = { sent: boolean; error: string | null };

const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";
const platformLabel = (p: string) => PLATFORM_META[p as Platform]?.label ?? p;

/** The public "Request to join" form, on the landing page and on /request. */
export async function requestJoinAction(_: JoinState | null, form: FormData): Promise<JoinState> {
  const parsed = parseJoinForm((k) => String(form.get(k) ?? ""), (k) => form.getAll(k).map(String));
  if (parsed.ok === "bot") return { sent: true, error: null };
  if (!parsed.ok) return { sent: false, error: parsed.error };
  const d = parsed.data;

  const h = await headers();
  const ip = clientIp(h);
  if (ip && (await db.joinRequest.count({ where: { ip, createdAt: { gt: new Date(Date.now() - 3600_000) } } })) >= JOIN_PER_IP_PER_HOUR) {
    return { sent: false, error: "We already have several requests from you — we'll be in touch shortly." };
  }

  try {
    const r = await db.joinRequest.create({
      data: { ...d, source: form.get("source") === "link" ? "link" : "landing", ip, userAgent: (h.get("user-agent") ?? "").slice(0, 255) },
    });
    await notifyAdmins(r.id, d.name, joinSummary(d, platformLabel));
  } catch (e) {
    console.error("[join request]", (e as Error).message);
    return { sent: false, error: "Something went wrong on our side. Please try again in a moment." };
  }
  return { sent: true, error: null };
}

/** Emails every active Gildana admin. A mail failure never loses the request: it is already saved. */
async function notifyAdmins(id: string, name: string, body: string) {
  await loadSettings();
  if (!mailEnabled()) return;
  const admins = await db.user.findMany({ where: { role: "ADMIN", active: true }, select: { email: true } });
  for (const a of admins) {
    await sendMail({
      to: a.email,
      subject: `Join request from ${name}`,
      text: `${body}\n\nOpen it: ${appUrl()}/admin/requests?id=${id}`,
    }).catch((e) => console.error("[join request mail]", (e as Error).message));
  }
}

// ───────── Admin → Join requests ─────────

export async function saveJoinRequestAction(form: FormData) {
  await requireAdmin();
  const id = String(form.get("id"));
  const r = await db.joinRequest.findUniqueOrThrow({ where: { id } });
  const st = String(form.get("status") ?? r.status);
  // "Converted" is set by opening a workspace, not by hand.
  const status = isJoinStatus(st) && (st !== "converted" || r.clientId) ? st : r.status;
  await db.joinRequest.update({ where: { id }, data: { status, notes: String(form.get("notes") ?? "").trim().slice(0, 5000) } });
  revalidatePath("/admin/requests");
}

export async function deleteJoinRequestAction(form: FormData) {
  await requireAdmin();
  await db.joinRequest.deleteMany({ where: { id: String(form.get("id")) } });
  redirect("/admin/requests");
}

export type ConvertResult = { ok: boolean; message: string; invite?: string; clientId?: string } | null;

/**
 * Opens a workspace from a request: the client (and, for a brand, its first
 * company), the requester as its owner, and an invitation to set a password.
 * When email isn't set up, the invitation link is returned to send by hand.
 */
export async function convertJoinRequestAction(_: ConvertResult, form: FormData): Promise<ConvertResult> {
  const v = await requireAdmin();
  const r = await db.joinRequest.findUnique({ where: { id: String(form.get("id")) } });
  if (!r) return { ok: false, message: "That request is gone." };
  if (r.clientId) return { ok: false, message: "A workspace was already opened from this request." };

  const name = String(form.get("workspace") ?? "").trim().slice(0, 160) || r.company || r.name;
  const email = String(form.get("email") ?? r.email).trim().toLowerCase().slice(0, 190);
  const isAgency = form.get("isAgency") === "on";
  const currency = (String(form.get("currency") ?? "USD").trim().toUpperCase().match(/^[A-Z]{3}$/)?.[0]) ?? "USD";
  if (await db.user.findUnique({ where: { email } })) return { ok: false, message: `${email} already has an account. Add them to a workspace from its Team page instead.` };

  // Claim the request first so two clicks can't open two workspaces.
  const claimed = await db.joinRequest.updateMany({ where: { id: r.id, clientId: null }, data: { status: "converted" } });
  if (!claimed.count) return { ok: false, message: "A workspace was already opened from this request." };

  let userId = "";
  let clientId = "";
  try {
    await db.$transaction(async (tx) => {
      const client = await tx.client.create({ data: { name, isAgency, reportingCurrency: currency } });
      if (!isAgency) await tx.company.create({ data: { clientId: client.id, name } });
      const u = await tx.user.create({ data: { email, name: r.name, role: "OWNER", clientId: client.id, passwordHash: await bcrypt.hash(randomToken(24), 12) } });
      clientId = client.id; userId = u.id;
      const note = `${r.notes ? r.notes + "\n" : ""}Workspace “${name}” opened by ${v.email} on ${new Date().toISOString().slice(0, 10)}.`;
      await tx.joinRequest.update({ where: { id: r.id }, data: { clientId: client.id, notes: note.slice(0, 5000) } });
    });
  } catch (e) {
    await db.joinRequest.updateMany({ where: { id: r.id, clientId: null }, data: { status: r.status } });
    return { ok: false, message: `Couldn't open the workspace: ${(e as Error).message}` };
  }

  const token = await createResetToken(userId, "", "invite");
  const link = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  // No revalidatePath here: in a server action it re-renders the current page, which would
  // unmount this form and lose the invitation link below, the only copy when email isn't set up.
  // The request and client pages read the session, so they are rendered fresh on the next visit.
  await loadSettings();
  if (!mailEnabled()) return { ok: true, message: `Workspace opened. Email isn't set up, so send ${email} this invitation link yourself (valid 7 days):`, invite: link, clientId };
  try {
    await sendMail({
      to: email,
      subject: `Your Gildana Insights workspace is ready`,
      text: `Hello ${r.name},\n\nYour workspace “${name}” on Gildana Insights is ready. Set your password to get started (the link works for 7 days):\n\n${link}\n\nGildana`,
    });
    return { ok: true, message: `Workspace opened and the invitation was emailed to ${email}.`, clientId };
  } catch (e) {
    return { ok: true, message: `Workspace opened, but the email failed (${(e as Error).message}). Send this link yourself:`, invite: link, clientId };
  }
}
