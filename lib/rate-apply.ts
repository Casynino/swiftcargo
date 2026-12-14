import "server-only";

import { Prisma, type RateBasis, type ServiceType } from "@prisma/client";

import { recordAudit, recordFieldChange } from "@/lib/audit";
import { usdToTzs } from "@/lib/currency";
import { applyVat } from "@/lib/pricing";
import { carriesAgreedRate } from "@/lib/price-confirmation";
import type { TxClient } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";

/**
 * A NEW BOOK RATE REACHES THE BILLS STILL OPEN.
 *
 * By the owner's decision (14 December 2026) changing a rate also re-prices the
 * bills already raised for those goods, issued ones included, while the cargo
 * has not been collected. Left as they were:
 *  - a bill with any payment on it, verified or still waiting to be checked;
 *  - a special rate agreed for a consignment or a customer, or a freight typed
 *    as a total — we gave the customer that figure;
 *  - cargo already collected, and cancelled bills.
 *
 * Only the price per unit moves. Volumes are as billed (a measurement never
 * moves a bill), extra charges and discounts stay, the shillings are struck at
 * the rate pinned on the bill, and its accounts are untouched.
 */

type Edited = {
  service: ServiceType;
  /** Null is the general rate. */
  cargoType: string | null;
  currency: string;
  basis: RateBasis;
};

export type RateBillPlan = {
  invoiceId: string;
  number: string;
  reference: string;
  status: "DRAFT" | "ISSUED" | "OVERDUE";
  currency: string;
  oldTotal: Prisma.Decimal;
  newTotal: Prisma.Decimal;
  items: { id: string; unitPrice: Prisma.Decimal; amount: Prisma.Decimal }[];
  oldRate: Prisma.Decimal | null;
  rate: Prisma.Decimal | null;
  subtotal: Prisma.Decimal;
  vatAmount: Prisma.Decimal;
  totalTzs: Prisma.Decimal | null;
};

const UNIT: Partial<Record<RateBasis, string>> = { PER_CBM: "CBM", PER_KG: "kg" };

export async function planRateChange(
  client: TxClient,
  edited: Edited,
  newRate: Prisma.Decimal
): Promise<RateBillPlan[]> {
  const unit = UNIT[edited.basis];
  if (!unit) return [];

  /* The general rate only reaches goods with no live rate of their own. */
  const banded = new Set(
    edited.cargoType === null
      ? (
          await client.shippingRate.findMany({
            where: { active: true, service: edited.service, cargoType: { not: null } },
            select: { cargoType: true },
          })
        ).map((r) => r.cargoType)
      : []
  );

  const invoices = await client.invoice.findMany({
    where: {
      status: { in: ["DRAFT", "ISSUED", "OVERDUE"] },
      currency: edited.currency,
      payments: { none: { status: { in: ["VERIFIED", "PENDING"] } } },
      cargo: {
        service: edited.service,
        deletedAt: null,
        status: { notIn: ["COLLECTED", "DELIVERED", "CANCELLED"] },
        release: { is: null },
      },
    },
    include: {
      items: true,
      cargo: {
        select: {
          reference: true,
          commodity: true,
          packages: { where: { deletedAt: null, cargoType: { not: null } }, select: { id: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const plans: RateBillPlan[] = [];
  for (const invoice of invoices) {
    if (invoice.rateBasis === "FLAT" || carriesAgreedRate(invoice)) continue;

    const typed = invoice.cargo.packages.length > 0;
    const matches = (description: string) => {
      /* A typed line's charge is written "goods — kind"; cargo taken in without
         lines is priced on its commodity. */
      const kind = typed ? (description.split(" — ").at(-1) ?? null) : invoice.cargo.commodity;
      return edited.cargoType === null ? !kind || !banded.has(kind) : kind === edited.cargoType;
    };

    const freight = invoice.items.filter((i) => i.category === "Freight");
    const moved = freight
      .filter((i) => i.unit === unit && matches(i.description) && !i.unitPrice.equals(newRate))
      .map((i) => ({ id: i.id, unitPrice: newRate, amount: i.quantity.mul(newRate).toDecimalPlaces(2) }));
    if (moved.length === 0) continue;

    const byId = new Map(moved.map((m) => [m.id, m]));
    const subtotal = invoice.items.reduce(
      (sum, i) => sum.add(byId.get(i.id)?.amount ?? i.amount),
      new Prisma.Decimal(0)
    );
    if (subtotal.lessThan(0)) continue;
    const { vatAmount, total } = applyVat(subtotal, invoice.vatPercent, invoice.vatInclusive);

    /* One figure in the head only when every line is charged the same. */
    const prices = freight.map((i) => byId.get(i.id)?.unitPrice ?? i.unitPrice);
    const rate = prices.every((p) => p.equals(prices[0]!)) ? prices[0]! : null;

    plans.push({
      invoiceId: invoice.id,
      number: invoice.number,
      reference: invoice.cargo.reference,
      status: invoice.status as RateBillPlan["status"],
      currency: invoice.currency,
      oldTotal: invoice.total,
      newTotal: total,
      items: moved,
      oldRate: invoice.appliedRate,
      rate,
      subtotal,
      vatAmount,
      totalTzs: invoice.fxRate ? usdToTzs(total, invoice.fxRate) : null,
    });
  }
  return plans;
}

/** Writes the plan inside the caller's transaction, old figures first. */
export async function applyRateChange(
  tx: TxClient,
  actor: SessionUser,
  plans: RateBillPlan[],
  reason: string
) {
  for (const plan of plans) {
    /* A claim first: a payment recorded or a bill changed in the same second
       wins, and that bill is left alone. */
    const claim = await tx.invoice.updateMany({
      where: {
        id: plan.invoiceId,
        status: plan.status,
        total: plan.oldTotal,
        payments: { none: { status: { in: ["VERIFIED", "PENDING"] } } },
      },
      data: {
        appliedRate: plan.rate,
        standardRate: plan.rate,
        subtotal: plan.subtotal,
        vatAmount: plan.vatAmount,
        total: plan.newTotal,
        totalTzs: plan.totalTzs,
      },
    });
    if (claim.count === 0) continue;

    await recordFieldChange(
      {
        actor,
        entity: "Invoice",
        entityId: plan.invoiceId,
        field: "total",
        oldValue: plan.oldTotal.toString(),
        newValue: plan.newTotal.toString(),
        reason,
      },
      tx
    );
    for (const item of plan.items) {
      await tx.invoiceItem.update({
        where: { id: item.id },
        data: { unitPrice: item.unitPrice, amount: item.amount },
      });
    }
    await recordAudit(
      {
        actor,
        action: "invoice.reprice",
        entity: "Invoice",
        entityId: plan.invoiceId,
        summary: `Re-priced ${plan.number} (${plan.reference}) from ${plan.currency} ${plan.oldTotal} to ${plan.currency} ${plan.newTotal}: ${reason}`,
        metadata: {
          from: plan.oldTotal.toString(),
          to: plan.newTotal.toString(),
          oldRate: plan.oldRate?.toString() ?? null,
          rate: plan.items[0]!.unitPrice.toString(),
        },
      },
      tx
    );
  }
}
