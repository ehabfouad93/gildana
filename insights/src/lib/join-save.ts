import "server-only";
import type { Platform } from "@prisma/client";
import { db } from "@/lib/db";
import { clientIp, JOIN_PER_IP_PER_HOUR, joinSummary, parseJoinForm, type JoinSource } from "@/lib/join-request";
import { mailEnabled, sendMail } from "@/lib/mail";
import { PLATFORM_META } from "@/lib/platforms";
import { loadSettings } from "@/lib/settings";

export type JoinState = { sent: boolean; error: string | null };

const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";
const platformLabel = (p: string) => PLATFORM_META[p as Platform]?.label ?? p;

/**
 * Checks and stores one "Request to join", from any of its forms: the landing
 * page, /request, or the Gildana website (POST /api/join). Then emails the admins.
 */
export async function saveJoinRequest(form: FormData, h: Headers, source: JoinSource): Promise<JoinState> {
  const parsed = parseJoinForm((k) => String(form.get(k) ?? ""), (k) => form.getAll(k).map(String));
  if (parsed.ok === "bot") return { sent: true, error: null };
  if (!parsed.ok) return { sent: false, error: parsed.error };
  const d = parsed.data;

  const ip = clientIp(h);
  if (ip && (await db.joinRequest.count({ where: { ip, createdAt: { gt: new Date(Date.now() - 3600_000) } } })) >= JOIN_PER_IP_PER_HOUR) {
    return { sent: false, error: "We already have several requests from you — we'll be in touch shortly." };
  }

  try {
    const r = await db.joinRequest.create({ data: { ...d, source, ip, userAgent: (h.get("user-agent") ?? "").slice(0, 255) } });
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
    await sendMail({ to: a.email, subject: `Join request from ${name}`, text: `${body}\n\nOpen it: ${appUrl()}/admin/requests?id=${id}` })
      .catch((e) => console.error("[join request mail]", (e as Error).message));
  }
}
