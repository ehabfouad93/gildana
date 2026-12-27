import type { Platform } from "@prisma/client";

export const PLATFORMS: Platform[] = ["META", "GOOGLE", "LINKEDIN", "SNAPCHAT", "TIKTOK", "DV360", "STACKADAPT"];
/** Programmatic DSPs (advertisers → line items / campaigns), shown on the Programmatic page. */
export const DSPS: Platform[] = ["DV360", "STACKADAPT"];

/** Signal Green platform colours: one family of greens and blues, sand and lime for the rest. */
export const PLATFORM_META: Record<Platform, { label: string; color: string; adSetLabel: string; slug: string }> = {
  META:     { label: "Meta",       color: "#12B76A", adSetLabel: "Ad sets",   slug: "meta" },
  GOOGLE:   { label: "Google Ads", color: "#0E9384", adSetLabel: "Ad groups", slug: "google" },
  LINKEDIN: { label: "LinkedIn",   color: "#3B9EEB", adSetLabel: "Campaigns", slug: "linkedin" },
  SNAPCHAT: { label: "Snapchat",   color: "#8ACB1F", adSetLabel: "Ad squads", slug: "snapchat" },
  TIKTOK:   { label: "TikTok",     color: "#2ED3B7", adSetLabel: "Ad groups", slug: "tiktok" },
  DV360:    { label: "Display & Video 360", color: "#F3B547", adSetLabel: "Line items", slug: "dv360" },
  STACKADAPT: { label: "StackAdapt", color: "#6E8B7D", adSetLabel: "Campaigns", slug: "stackadapt" },
};

export function platformFromSlug(s: string): Platform | null {
  const hit = PLATFORMS.find((p) => PLATFORM_META[p].slug === s.toLowerCase());
  return hit ?? null;
}
