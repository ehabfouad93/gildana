import { NextResponse } from "next/server";
import { joinFormOrigins, joinReturnUrl } from "@/lib/join-request";
import { saveJoinRequest } from "@/lib/join-save";
import { publicUrl } from "@/lib/app-url";

/**
 * "Request to join" posted from the Gildana website (a plain HTML form, no
 * script needed). Stored like the landing-page form, with source "site", then
 * the visitor is sent back to the page they came from (field `return`), which
 * must be on an origin in JOIN_FORM_ORIGINS.
 */
export async function POST(req: Request) {
  let form: FormData;
  try { form = await req.formData(); } catch { return new NextResponse("Send the form as a normal HTML form post.", { status: 400 }); }
  const result = await saveJoinRequest(form, req.headers, "site");
  const back = joinReturnUrl(String(form.get("return") ?? ""), joinFormOrigins(), result);
  if (back) return NextResponse.redirect(back, 303);
  // No allowed page to go back to: show the outcome on Insights' own /request page.
  return NextResponse.redirect(publicUrl(result.sent ? "/request?sent=1" : "/request", req), 303);
}
