import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { CustomerForm } from "@/components/app/customer-form";
import { PageHeader } from "@/components/app/page-header";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/session";

import { primeLocale } from "@/lib/server-t";
import { fill } from "@/lib/i18n";
import { T } from "@/lib/server-t";
export const metadata: Metadata = { title: "Edit customer" };

export default async function EditCustomerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await primeLocale();
  await requirePermission("customer.manage");
  const { id } = await params;

  const customer = await prisma.customer.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      code: true,
      fullName: true,
      businessName: true,
      phone: true,
      altPhone: true,
      email: true,
      address: true,
      city: true,
      taxId: true,
      notes: true,
    },
  });
  if (!customer) notFound();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title={fill(T("Edit {0}"), customer.fullName)}
        description={fill(T("{0}. A new name also changes the shipping mark, their cargo and their delivery notes. Boxes already in Guangzhou carry the old mark, so tell the supplier the new one."), customer.code)}
        back={{ href: `/app/customers/${customer.id}`, label: customer.fullName }}
      />
      <CustomerForm customer={customer} />
    </div>
  );
}
