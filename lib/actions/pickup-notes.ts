"use server";

import { revalidatePath } from "next/cache";

import { recordAudit } from "@/lib/audit";
import { CREDIT_TERMS, creditDueFrom, paidShare } from "@/lib/credit-terms";
import { formatCurrency } from "@/lib/currency";
import { owedAcross } from "@/lib/invoice-balance";
import { writePickupNote } from "@/lib/pickup-note";
import { prisma } from "@/lib/prisma";
import { formMessage } from "@/lib/safe-error";
import { authorize } from "@/lib/session";

export type ActionState = { error?: string; ok?: string; id?: string };

/**
 * THE NOTE THAT LETS SOMEBODY COLLECT.
 *
 * Finance issues it the moment a consignment is settled, and it is what the
 * customer brings to the Dar counter. The warehouse does not decide whether
 * goods may go — it reads the note and checks the box against it.
 *
 * Settled is COMPUTED, never asserted: every live invoice on the consignment,
 * less every verified payment. A note cannot be written for a consignment that
 * still owes money, and no permission grants an exception — that is the whole
 * point of the note existing.
 *
 * The one way out is a release on credit, and that is computed too: at least
 * half of the bill verified as paid (lib/credit-terms.ts), the rest due ten
 * days on, and the weekly late charge pinned on the note. Nobody picks the
 * terms and nobody can type their way past the half.
 *
 * The amount on it is a snapshot. A note in somebody's hand has to stay
 * truthful about what was settled on the day it was written, even if the
 * invoice is adjusted afterwards.
 */
export async function issuePickupNote(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await authorize("payment.verify");
  return issueFor(actor, {
    cargoId: String(formData.get("cargoId") ?? ""),
    onCredit: String(formData.get("onCredit") ?? "") === "1",
    note: String(formData.get("creditReason") ?? "").trim(),
    halfCounted: false,
  });
}

type Issuer = Awaited<ReturnType<typeof authorize>>;

/*
  One consignment's note, for a caller that has already been authorised.

  Not exported: an exported function in this file is an endpoint, and
  `halfCounted` is a promise only releaseSeveralOnCredit may make — it has
  counted the half across every ticked consignment together, which one
  consignment looked at alone could fail.
*/
async function issueFor(
  actor: Issuer,
  input: { cargoId: string; onCredit: boolean; note: string; halfCounted: boolean }
): Promise<ActionState> {
  const { cargoId, onCredit } = input;
  /*
    LETTING IT GO BEFORE THE MONEY ARRIVES.

    The rule is that nothing leaves unpaid. This is the recorded exception: a
    named person released it, half is already in, and the debt stays on the
    books. It is never silent — the note itself says "released on credit", so
    the counter and the customer are both looking at the same fact.
  */
  const creditDueAt = onCredit ? creditDueFrom() : null;
  const cargo = await prisma.cargo.findFirst({
    where: { id: cargoId, deletedAt: null },
    include: {
      receiver: { select: { id: true, fullName: true } },
      pickupNote: true,
      release: { select: { id: true } },
      invoices: { include: { payments: true } },
    },
  });
  if (!cargo) return { error: "That cargo no longer exists." };

  if (cargo.pickupNote && cargo.pickupNote.status === "ACTIVE") {
    return {
      ok: `${cargo.pickupNote.noteNumber} is already out with the customer.`,
      id: cargo.pickupNote.id,
    };
  }
  /* A spent note is the record that the boxes went. Writing over it would
     re-open a permission for goods that are no longer on the floor. */
  if (cargo.release || cargo.pickupNote?.status === "USED") {
    return { error: `${cargo.reference} has already been collected.` };
  }

  const live = cargo.invoices.filter(
    (i) => i.status !== "DRAFT" && i.status !== "CANCELLED"
  );
  if (live.length === 0) {
    return { error: "Nothing has been billed on this consignment yet." };
  }

  const owed = owedAcross(live);
  if (owed.owes && !onCredit) {
    return {
      error: `Still owing ${owed.primary}${owed.equivalent ? ` (${owed.equivalent})` : ""}. A pickup note cannot be written until it is settled — or released on credit, with a reason.`,
    };
  }
  const share = paidShare(live);
  if (owed.owes && !input.halfCounted && !share.enough) {
    return {
      error: `${cargo.reference} can go on credit once half of the bill is paid — ${formatCurrency(share.shortBy, share.currency)} more is needed.`,
    };
  }
  const creditReason =
    input.note ||
    `Paid ${formatCurrency(share.paid, share.currency)} of ${formatCurrency(share.total, share.currency)}; the rest within ${CREDIT_TERMS.days} days`;

  let written: Awaited<ReturnType<typeof writePickupNote>>;
  try {
    written = await prisma.$transaction(async (tx) => {
      /* Two presses at once both pass the check above; only one may write,
         or the second quietly replaces the code the first just printed. */
      const current = await tx.pickupNote.findUnique({
        where: { cargoId: cargo.id },
        select: { status: true },
      });
      if (current && current.status !== "CANCELLED") {
        throw new Error("A pickup note was written for this consignment a moment ago.");
      }
      return writePickupNote(tx, {
        cargo,
        live,
        actorId: actor.id,
        credit: owed.owes
          ? { reason: creditReason, dueAt: creditDueAt, latePercent: CREDIT_TERMS.latePercent }
          : null,
      });
    });
  } catch (error) {
    return { error: formMessage(error, "That note was not written.") };
  }
  const { note, owing } = written;

  await recordAudit({
    actor,
    action: "pickupNote.issue",
    entity: "PickupNote",
    entityId: note.id,
    summary: owing.greaterThan(0)
      ? `Released ${cargo.reference} ON CREDIT as ${note.noteNumber} — ${cargo.receiver.fullName} still owes ${live[0].currency} ${owing.toFixed(2)}: ${creditReason}`
      : `Issued ${note.noteNumber} for ${cargo.reference} — ${cargo.receiver.fullName}`,
    /* The one way goods leave before the money does. The credit decision is
       the thing the books are later reconciled against, so it is a field and
       not a phrase inside a sentence. */
    metadata: {
      cargoId: cargo.id,
      noteNumber: note.noteNumber,
      onCredit: owing.greaterThan(0),
      owing: owing.toFixed(2),
      currency: live[0]?.currency ?? null,
      creditDueAt: owing.greaterThan(0) ? (creditDueAt?.toISOString() ?? null) : null,
      latePercentWeekly: owing.greaterThan(0) ? CREDIT_TERMS.latePercent : null,
      reason: owing.greaterThan(0) ? creditReason : null,
    },
  });

  revalidatePath("/app/finance/pickup-notes");
  revalidatePath("/app/finance/collections");
  revalidatePath("/app/finance/credit");
  revalidatePath(`/app/cargo/${cargo.id}`);
  revalidatePath("/app/release");
  return { ok: `${note.noteNumber} issued.`, id: note.id };
}

/**
 * SEVERAL CONSIGNMENTS, ONE DECISION.
 *
 * A customer with five bills who asks to take the goods now and pay later is
 * asking once, and the merge screen is where Finance is standing when they
 * ask. Without this the desk had to leave it and release each consignment from
 * its own page with the same reason typed five times.
 *
 * The half is counted across all of them together, by the owner's decision:
 * a customer who has paid half of everything ticked takes everything ticked,
 * whichever bills the money happened to land on. Everything else is as a
 * single release — each consignment its own note marked "on credit", its own
 * audit line — and one that cannot go (already collected, nothing billed) is
 * named and left while the rest are released.
 */
export async function releaseSeveralOnCredit(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await authorize("payment.verify");

  const cargoIds = [
    ...new Set(formData.getAll("cargoId").map((v) => String(v)).filter(Boolean)),
  ].slice(0, 100);
  if (cargoIds.length === 0) return { error: "Tick the cargo first." };

  const bills = await prisma.invoice.findMany({
    where: {
      cargoId: { in: cargoIds },
      cargo: { deletedAt: null },
      status: { notIn: ["DRAFT", "CANCELLED"] },
    },
    include: { payments: true },
  });
  const share = paidShare(bills);
  if (!share.enough) {
    return {
      error:
        bills.length === 0
          ? "Nothing has been billed on that cargo yet."
          : `These can go on credit once half of the ${formatCurrency(share.total, share.currency)} is paid — ${formatCurrency(share.shortBy, share.currency)} more is needed.`,
    };
  }
  const note =
    String(formData.get("creditReason") ?? "").trim() ||
    `Paid ${formatCurrency(share.paid, share.currency)} of ${formatCurrency(share.total, share.currency)} across ${cargoIds.length} consignment(s); the rest within ${CREDIT_TERMS.days} days`;

  const released: string[] = [];
  const refused: string[] = [];
  for (const cargoId of cargoIds) {
    const result = await issueFor(actor, { cargoId, onCredit: true, note, halfCounted: true });
    if (result.error) refused.push(result.error);
    else if (result.ok) released.push(result.ok);
  }

  if (refused.length > 0) {
    return {
      error: `${released.length > 0 ? `${released.join(" ")} ` : ""}Not released: ${refused.join(" ")}`,
    };
  }
  return { ok: released.join(" ") };
}

export type CreditQuote = {
  total: string;
  paid: string;
  /** What must still be handed over for the half to be in. "TZS 0" once it is. */
  payFirst: string;
  /** What is left for the ten days once the half is in. */
  rest: string;
  enough: boolean;
};

/**
 * WHAT A RELEASE ON CREDIT WOULD COST, BEFORE ANYBODY PRESSES.
 *
 * The release dialog reads this so the desk can tell the customer the figure —
 * what to pay now, what is left for the ten days — instead of finding out from
 * a refusal. It is the same count the release itself makes (paidShare over the
 * consignments' live bills), and it decides nothing: the release counts again.
 */
export async function creditQuote(cargoIds: string[]): Promise<CreditQuote | null> {
  await authorize("payment.verify");
  const ids = [...new Set((Array.isArray(cargoIds) ? cargoIds : []).map(String).filter(Boolean))].slice(0, 100);
  if (ids.length === 0) return null;
  const bills = await prisma.invoice.findMany({
    where: {
      cargoId: { in: ids },
      cargo: { deletedAt: null },
      status: { notIn: ["DRAFT", "CANCELLED"] },
    },
    include: { payments: true },
  });
  if (bills.length === 0) return null;
  const share = paidShare(bills);
  const rest = share.total.sub(share.paid).sub(share.shortBy);
  return {
    total: formatCurrency(share.total, share.currency),
    paid: formatCurrency(share.paid, share.currency),
    payFirst: formatCurrency(share.shortBy, share.currency),
    rest: formatCurrency(rest.greaterThan(0) ? rest : 0, share.currency),
    enough: share.enough,
  };
}

/**
 * Withdraw one.
 *
 * A note that was written in error, or against a payment that has since been
 * reversed. It is never deleted: the customer may be holding a printout, and
 * the counter has to be able to see that the note it is looking at is dead.
 */
export async function cancelPickupNote(
  _prev: ActionState,
  formData: FormData
): Promise<ActionState> {
  const actor = await authorize("payment.verify");

  const id = String(formData.get("noteId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim() || "No reason given";

  const claim = await prisma.pickupNote.updateMany({
    where: { id, status: "ACTIVE" },
    data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: reason },
  });
  if (claim.count === 0) {
    return { error: "That note is not active — it may already be used." };
  }

  const note = await prisma.pickupNote.findUnique({
    where: { id },
    select: { noteNumber: true, cargoId: true },
  });

  await recordAudit({
    actor,
    action: "pickupNote.cancel",
    entity: "PickupNote",
    entityId: id,
    summary: `Withdrew ${note?.noteNumber ?? id}: ${reason}`,
    metadata: {
      cargoId: note?.cargoId ?? null,
      noteNumber: note?.noteNumber ?? null,
      oldValue: "ACTIVE",
      newValue: "CANCELLED",
      reason,
    },
  });

  revalidatePath("/app/finance/pickup-notes");
  if (note) revalidatePath(`/app/cargo/${note.cargoId}`);
  return { ok: "Withdrawn." };
}
