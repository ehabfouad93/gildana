import { redirect } from "next/navigation";
import { ImportForm } from "@/components/crm-forms";
import { CustomersNav } from "@/components/customers-nav";
import { PageHeader } from "@/components/shell";
import { db } from "@/lib/db";
import { canEdit, canFeature, companyWhere, requireModule } from "@/lib/tenancy";

export const metadata = { title: "Import" };

/** Historical leads, stages and sales from a CRM export — they become profiles and timeline events, and feed the predictions. */
export default async function Import() {
  const v = await requireModule("customers");
  if (!canEdit(v) || !canFeature(v, "customers.crm")) redirect("/customers");
  const companies = await db.company.findMany({ where: { clientId: v.clientId, ...companyWhere(v) }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  return (
    <>
      <PageHeader title="Customers" sub="Import a CRM export: leads, stages, meetings, reservations and sales" />
      <CustomersNav active="/customers/import" />
      <div className="card mb-4"><ImportForm companies={companies} mustPick={!!v.access} /></div>
      <div className="card text-sm text-muted">
        Each row needs a CRM ID, phone or email. Rows with a stage become that step on the person&apos;s timeline (with its date, so history counts in next-step predictions); rows without one are added as CRM contacts. Re-importing the same file doesn&apos;t duplicate anything. Up to 20,000 rows per file.
      </div>
    </>
  );
}
