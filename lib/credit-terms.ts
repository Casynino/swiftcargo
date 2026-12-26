import { Prisma } from "@prisma/client";

import { CREDIT_TERMS } from "@/lib/credit-rule";
import { balanceOf } from "@/lib/invoice-balance";

export { CREDIT_TERMS };

/**
 * WHAT A RELEASE ON CREDIT COSTS AND ALLOWS.
 *
 * By the owner's decision (26 December 2026) goods leave before the bill is
 * settled on one set of terms only: at least half of the whole bill is paid
 * first, the rest is due ten days after the release, and from the eleventh day
 * a tenth of whatever is still unpaid is added to the bill, and again every
 * seven days after that, until it is paid. The charge grows on itself — the
 * second week's tenth is taken from a figure that already holds the first.
 *
 * The percent is copied onto the pickup note when the goods go
 * (`PickupNote.creditLatePercent`), so changing a figure here never reaches a
 * customer who was released on the old one.
 */
const DAY = 86_400_000;
/* Dar es Salaam keeps UTC+3 all year, and a charge lands on Dar's calendar:
   a bill due on the 5th is late on the 6th there, not when the server's day
   turns. */
const DAR_OFFSET = 3 * 3_600_000;
const darDay = (at: Date) => Math.floor((at.getTime() + DAR_OFFSET) / DAY);

/** The day the rest falls due, counted from the release. */
export function creditDueFrom(released: Date = new Date()): Date {
  return new Date(released.getTime() + CREDIT_TERMS.days * DAY);
}

/**
 * How many late charges a bill should be carrying by now: none up to and on
 * the due day, one from the day after, another each seventh day from there.
 */
export function lateChargesDue(dueAt: Date, now: Date = new Date()): number {
  const late = darDay(now) - darDay(dueAt);
  if (late < 1) return 0;
  return 1 + Math.floor((late - 1) / CREDIT_TERMS.lateEveryDays);
}

/** The Dar day the next charge lands, for telling the customer. */
export function nextLateChargeAt(dueAt: Date, now: Date = new Date()): Date {
  const due = lateChargesDue(dueAt, now);
  return new Date(dueAt.getTime() + (1 + due * CREDIT_TERMS.lateEveryDays) * DAY);
}

/** One week's charge on what is unpaid, to the cent. */
export function lateChargeOn(
  outstanding: Prisma.Decimal,
  percent: Prisma.Decimal | number | string = CREDIT_TERMS.latePercent
): Prisma.Decimal {
  return outstanding.mul(new Prisma.Decimal(percent)).div(100).toDecimalPlaces(2);
}

/**
 * HAS HALF BEEN PAID?
 *
 * Counted across every bill handed in together — one consignment's bills, or
 * all the ticked ones on a merged payment — so a customer who settles one bill
 * whole and nothing on the next has still paid their half. Only verified money
 * counts (balanceOf), and a bill paid over its total counts only up to it.
 * Summed in shillings when every bill has a shilling figure; otherwise in the
 * bills' own currency, never a mix of the two.
 *
 * A shortfall the desk cleared is not money. It is stored as a verified
 * payment marked `writtenOff`, so counted as it stands it would let a tenth
 * in cash and a "clear" of the rest pass for half. The half is of what the
 * customer actually handed over.
 */
type BillLike = Parameters<typeof balanceOf>[0];
type CountedInvoice = Omit<BillLike, "payments"> & {
  payments: (BillLike["payments"][number] & { writtenOff?: boolean | null })[];
};

export function paidShare(invoices: CountedInvoice[]) {
  const balances = invoices.map((invoice) =>
    balanceOf({ ...invoice, payments: invoice.payments.filter((p) => !p.writtenOff) })
  );
  const inTzs = balances.length > 0 && balances.every((b) => b.totalTzs && b.paidTzs);
  let total = new Prisma.Decimal(0);
  let paid = new Prisma.Decimal(0);
  for (const b of balances) {
    const billed = inTzs && b.totalTzs ? b.totalTzs : b.total;
    const landed = inTzs && b.paidTzs ? b.paidTzs : b.paid;
    total = total.add(billed);
    paid = paid.add(Prisma.Decimal.min(landed, billed));
  }
  /* Rounded down: half of an odd shilling is not a shilling anybody can pay. */
  const needed = total
    .mul(CREDIT_TERMS.minPaidPercent)
    .div(100)
    .toDecimalPlaces(inTzs ? 0 : 2, Prisma.Decimal.ROUND_DOWN);
  const shortBy = Prisma.Decimal.max(needed.sub(paid), 0);
  return {
    currency: inTzs ? "TZS" : (balances[0]?.currency ?? "USD"),
    total,
    paid,
    needed,
    shortBy,
    enough: total.greaterThan(0) && !shortBy.greaterThan(0),
  };
}
