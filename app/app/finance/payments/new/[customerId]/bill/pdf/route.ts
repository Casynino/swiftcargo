import { NextResponse } from "next/server";

import { t } from "@/lib/i18n";
import { renderInvoicePdf } from "@/lib/invoice-pdf";
import { invoiceLogo } from "@/lib/invoice-pdf-data";
import { loadMergedInvoicePdf } from "@/lib/merged-invoice-pdf-data";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/session";

/* jsPDF and Prisma need Node, never the edge. */
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * THE COMBINED BILL, AS AN ACTUAL FILE.
 *
 * The staff page's "Print" button opens the browser's print dialog, which on
 * a phone produces nothing to attach anywhere — the same reason the single
 * invoice has its own `/pdf` route. This is that route for the covering
 * statement: every one of this customer's open bills, read fresh.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ customerId: string }> }
) {
  await requirePermission("finance.view");
  const { customerId } = await params;

  const invoices = await prisma.invoice.findMany({
    where: { customerId, status: { in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] } },
    select: { id: true },
  });
  const ids = invoices.map((i) => i.id);

  if (ids.length < 2) {
    return NextResponse.json(
      { error: t("en", "At least two open bills are needed for a combined bill.") },
      { status: 409 }
    );
  }

  const loaded = await loadMergedInvoicePdf(ids);
  if (!loaded) {
    return NextResponse.json({ error: t("en", "Bills not found.") }, { status: 404 });
  }

  const pdf = renderInvoicePdf({ ...loaded.input, logo: await invoiceLogo() });
  const { ascii, full } = loaded.fileName;

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      /* Not "application/pdf": a phone's own browser has a built-in reader for
         that type and opens the file in it instead of saving it — the whole
         point of a download button. A type with no reader of its own is never
         opened, only saved; the name still ends in .pdf, so it still lands as
         a PDF once it is. */
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(full)}`,
      "Cache-Control": "no-store",
    },
  });
}
