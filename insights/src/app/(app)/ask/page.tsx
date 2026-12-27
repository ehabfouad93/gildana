import { redirect } from "next/navigation";
import { AskChat } from "@/components/ask-chat";
import { PageHeader } from "@/components/shell";
import { claudeEnabled } from "@/lib/claude";
import { db } from "@/lib/db";
import { homePath } from "@/lib/modules";
import { openaiEnabled } from "@/lib/openai";
import { accessWhere, canFeature, companyWhere, requireWorkspace } from "@/lib/tenancy";

export const metadata = { title: "Ask AI" };

/** Ask questions about your own ad numbers in plain words. */
export default async function Ask({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const qp = (await searchParams).q;
  const initial = (Array.isArray(qp) ? qp[0] : qp ?? "").slice(0, 500);
  const v = await requireWorkspace();
  if (!canFeature(v, "general.ai_chat")) redirect(homePath(v.modules));
  const [client, companies, accounts, sites] = await Promise.all([
    db.client.findUniqueOrThrow({ where: { id: v.clientId }, select: { defaultDays: true } }),
    db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.adAccount.count({ where: { connection: { clientId: v.clientId }, enabled: true, ...accessWhere(v.access) } }),
    db.site.count({ where: { company: { clientId: v.clientId } } }),
  ]);
  const reads = [`${accounts} ad account${accounts === 1 ? "" : "s"}`, sites ? `${sites} website${sites === 1 ? "" : "s"}` : "", "CRM"].filter(Boolean).join(" · ");
  const on = claudeEnabled() || openaiEnabled();
  return (
    <>
      <PageHeader title="Ask" sub="Ask in plain words, in English or Arabic. Answers come only from your own accounts, CRM and website." share={false} badges={<span className="pill bg-[#E4F1FC] text-[#1F6FB0]">Reads: {reads}</span>} />
      {on ? (
        <AskChat initial={initial} companies={companies} defaultDays={["7", "14", "30", "90"].includes(String(client.defaultDays)) ? String(client.defaultDays) : "30"}
          examples={["Which audiences generated the most sales?", "Which campaigns generated qualified leads?", "Which customers are most likely to purchase?", "Which projects have the highest conversion rates?", "Why did CPL increase?", "Where are customers dropping out of the funnel?", "What should we do next?", "ما هي أفضل الحملات أداءً ولماذا؟"]} />
      ) : (
        <div className="story text-sm"><span className="kick">Ask in plain words</span><h2 className="serif mt-0.5 mb-2 text-[28px] leading-[1.1] text-forest">The assistant is <em className="text-accent">not switched on</em> yet.</h2>No AI is connected yet. {v.isAdmin ? <>Add a Claude or OpenAI API key in <a className="text-accent underline" href="/admin/platforms">Admin → Platforms</a>.</> : "Ask Gildana to connect Claude or OpenAI."}</div>
      )}
    </>
  );
}
