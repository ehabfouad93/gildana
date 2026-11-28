import type { AdConnection } from "@prisma/client";
import { db } from "@/lib/db";
import { connectorFor } from "@/platforms";
import { dvSend } from "@/platforms/dv360";
import { toStatus } from "@/platforms/dv360/normalize";
import { setCampaignStatus } from "@/platforms/stackadapt";
import { freshToken } from "@/worker/sync";

/**
 * Changes on programmatic DSPs, through the To-do list (never automatically).
 * DV360: pause / resume campaigns and line items. StackAdapt: pause / resume
 * campaigns (a campaign group here pauses every campaign in it). Budgets on DSPs
 * live on insertion-order segments / campaign flights and are changed in the DSP.
 */
export async function dspChange(
  account: { id: string; platform: string; externalId: string; connection: AdConnection },
  level: string, e: { externalId: string }, change: { status?: "ACTIVE" | "PAUSED"; dailyBudget?: number },
) {
  if (change.dailyBudget != null) throw new Error("Budgets on programmatic platforms are set on insertion orders / campaign flights — change it in the DSP.");
  if (!change.status) return;
  const token = await freshToken(account.connection, connectorFor(account.platform as never, false));
  if (account.platform === "DV360") {
    const path = level === "ADSET" ? "lineItems" : level === "CAMPAIGN" ? "campaigns" : null;
    if (!path) throw new Error("In DV360, pause the line item or campaign — single creatives are switched in DV360 itself.");
    await dvSend(token, "PATCH", `advertisers/${account.externalId}/${path}/${e.externalId}?updateMask=entityStatus`, { entityStatus: toStatus(change.status) });
    return;
  }
  if (account.platform === "STACKADAPT") {
    if (level === "ADSET") return setCampaignStatus(token, e.externalId, change.status);
    if (level === "CAMPAIGN") {
      const sets = await db.adSet.findMany({ where: { accountId: account.id, campaign: { externalId: e.externalId } }, select: { externalId: true } });
      for (const s of sets) await setCampaignStatus(token, s.externalId, change.status);
      return;
    }
    throw new Error("StackAdapt: pause the campaign — single ads are switched in StackAdapt itself.");
  }
  throw new Error(`${account.platform} changes aren't supported.`);
}
