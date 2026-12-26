import "server-only";

import { Prisma } from "@prisma/client";

import { recordFieldChange } from "@/lib/audit";
import { lateChargeOn, lateChargesDue } from "@/lib/credit-terms";
import { usdToTzs } from "@/lib/currency";
import { formatDate } from "@/lib/format";
import { balanceOf } from "@/lib/invoice-balance";
import { refreshInvoiceStatus } from "@/lib/invoice-status";
import { applyVat } from "@/lib/pricing";
import { prisma } from "@/lib/prisma";

/** The category every late-payment line carries, and the only thing that
 * tells one from a storage or freight line. */
export const LATE_CATEGORY = "Late charge";

/**
 * THE LATE CHARGE GOES ON THE BILL BY ITSELF.
 *
 * Goods released on credit are owed within the days on the pickup note. From
 * the day after, each bill on that consignment still unpaid takes one "Late
 * charge" line — the note's percent of what the bill owes that day — and
 * another every seventh day. Each week is its own line and is never rewritten,
 * so the bill shows what was added and when; a week's charge is worked out on
 * a figure that already holds the weeks before it.
 *
 * Run with the nightly storage job, just after Dar midnight. Safe to repeat:
 * a bill already carrying this week's line is left alone. A bill settled in
 * the meantime takes nothing more.
 *
 * Only a note with a percent pinned on it is charged. Notes written before the
 * rule existed carry none and are left exactly as they were agreed.
 *
 * When a night is missed the lines owed are added together on what is unpaid
 * now — any payment made in between is in the customer's favour, never ours.
 */
export async function accrueLateCharges(
  options: { cargoIds?: string[]; now?: Date } = {}
): Promise<{ checked: number; charged: string[] }> {
  const now = options.now ?? new Date();
  const notes = await prisma.pickupNote.findMany({
    where: {
      ...(options.cargoIds ? { cargoId: { in: options.cargoIds } } : {}),
      onCredit: true,
      status: { not: "CANCELLED" },
      creditLatePercent: { not: null },
      creditDueAt: { not: null, lt: now },
      cargo: { deletedAt: null },
    },
    select: {
      noteNumber: true,
      creditDueAt: true,
      creditLatePercent: true,
      cargo: {
        select: {
          invoices: {
            where: { status: { notIn: ["DRAFT", "CANCELLED"] } },
            select: { id: true },
          },
        },
      },
    },
    take: 2000,
  });

  const charged: string[] = [];
  for (const note of notes) {
    if (!note.creditDueAt || !note.creditLatePercent) continue;
    const weeks = lateChargesDue(note.creditDueAt, now);
    if (weeks <= 0) continue;
    for (const invoice of note.cargo.invoices) {
      const added = await chargeBill(invoice.id, {
        weeks,
        percent: note.creditLatePercent,
        noteNumber: note.noteNumber,
        dueAt: note.creditDueAt,
      });
      if (added) charged.push(invoice.id);
    }
  }
  return { checked: notes.length, charged };
}

async function chargeBill(
  invoiceId: string,
  terms: { weeks: number; percent: Prisma.Decimal; noteNumber: string; dueAt: Date }
): Promise<boolean> {
  const added = await prisma.$transaction(async (tx) => {
    /* The nightly job and a run for one consignment must not both add this
       week's line. The row lock makes the second wait and then find it done. */
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} FOR UPDATE`;
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { payments: true, items: { where: { category: LATE_CATEGORY } } },
    });
    if (!invoice || invoice.status === "DRAFT" || invoice.status === "CANCELLED") return 0;

    let have = invoice.items.length;
    let subtotal = invoice.subtotal;
    let vatAmount = invoice.vatAmount;
    let total = invoice.total;
    let totalTzs = invoice.totalTzs;
    let lines = 0;

    while (have < terms.weeks) {
      const balance = balanceOf({ ...invoice, total, totalTzs });
      if (balance.settled || !balance.outstanding.greaterThan(0)) break;
      const charge = lateChargeOn(balance.outstanding, terms.percent);
      if (!charge.greaterThan(0)) break;

      /* The customer is told "ten percent of what is unpaid", so that is what
         the bill's total rises by. Where VAT is added on top, the line is
         written net so the total still moves by exactly the charge. */
      const onTop = !invoice.vatInclusive && invoice.vatPercent.greaterThan(0);
      const amount = onTop
        ? charge.div(invoice.vatPercent.div(100).add(1)).toDecimalPlaces(2)
        : charge;
      const week = have + 1;
      const unpaid = `${invoice.currency} ${balance.outstanding.toFixed(2)}`;

      await tx.invoiceItem.create({
        data: {
          invoiceId: invoice.id,
          description: `Late payment — week ${week}: ${terms.percent.toString()}% of ${unpaid} unpaid`,
          quantity: new Prisma.Decimal(1),
          unitPrice: amount,
          amount,
          category: LATE_CATEGORY,
          taxable: true,
        },
      });
      await recordFieldChange(
        {
          actor: null,
          entity: "Invoice",
          entityId: invoice.id,
          field: "lateCharge",
          oldValue: have === 0 ? "none" : `${have} week(s)`,
          newValue: `${week} week(s) · ${invoice.currency} ${amount.toFixed(2)} on ${unpaid} unpaid`,
          reason: `Released on credit as ${terms.noteNumber}, due ${formatDate(terms.dueAt)}; ${terms.percent.toString()}% of the unpaid amount each week, charged automatically`,
        },
        tx
      );

      subtotal = subtotal.add(amount);
      const restated = applyVat(subtotal, invoice.vatPercent, invoice.vatInclusive);
      vatAmount = restated.vatAmount;
      total = restated.total;
      totalTzs = invoice.fxRate ? usdToTzs(total, invoice.fxRate) : null;
      have = week;
      lines += 1;
    }

    if (lines > 0) {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: { subtotal, vatAmount, total, totalTzs },
      });
    }
    return lines;
  });
  if (added > 0) await refreshInvoiceStatus(invoiceId);
  return added > 0;
}
