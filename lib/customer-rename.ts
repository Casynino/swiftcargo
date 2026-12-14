import "server-only";

import type { Prisma } from "@prisma/client";

import { recordFieldChange } from "@/lib/audit";
import { distinctMark } from "@/lib/customer-name";
import { shippingMarkFor } from "@/lib/ids";
import type { TxClient } from "@/lib/prisma";
import type { SessionUser } from "@/lib/session";

type NoteSnapshot = Record<string, unknown> & {
  shippingMark?: string | null;
  sender?: { name?: string };
  receiver?: { name?: string };
  version?: number;
};

/**
 * A NAME PUT RIGHT IS PUT RIGHT EVERYWHERE IT WAS COPIED.
 *
 * By the owner's decision (14 December 2026) renaming a customer also renames
 * what carries the name: the shipping mark, the mark on their consignments,
 * their delivery notes (drawn again as a later version) and their login. Bills
 * and cargo pages read the name live and need nothing. A mark somebody typed
 * that is not the name is theirs and stays. A packing list already frozen went
 * with its container and is left as it was.
 *
 * Every old value goes to FieldChange. Returns the mark the customer now has.
 */
export async function followRename(
  tx: TxClient,
  actor: SessionUser,
  {
    customerId,
    code,
    oldName,
    newName,
    oldMark,
  }: { customerId: string; code: string; oldName: string; newName: string; oldMark: string | null }
): Promise<string | null> {
  const reason = "Customer name corrected";
  const change = (entity: string, entityId: string, field: string, from: string | null, to: string | null) =>
    recordFieldChange({ actor, entity, entityId, field, oldValue: from, newValue: to, reason }, tx);

  await change("Customer", customerId, "fullName", oldName, newName);

  let mark = oldMark;
  if (oldMark && distinctMark(oldName, oldMark) === null) {
    if (newName.trim().replace(/\s+/g, " ").toUpperCase() !== oldMark) {
      mark = await shippingMarkFor(tx, newName, code);
    }
  }

  if (oldMark && mark !== oldMark) {
    await change("Customer", customerId, "shippingMark", oldMark, mark);
    const carried = await tx.cargo.findMany({
      where: { senderId: customerId, shippingMark: oldMark, deletedAt: null },
      select: { id: true },
    });
    for (const cargo of carried) {
      await change("Cargo", cargo.id, "shippingMark", oldMark, mark);
    }
    await tx.cargo.updateMany({
      where: { id: { in: carried.map((c) => c.id) } },
      data: { shippingMark: mark },
    });
  }

  const notes = await tx.deliveryNote.findMany({
    where: { cargo: { OR: [{ senderId: customerId }, { receiverId: customerId }] } },
    select: { id: true, snapshot: true, cargo: { select: { senderId: true, receiverId: true } } },
  });
  for (const note of notes) {
    const was = note.snapshot as NoteSnapshot;
    const now: NoteSnapshot = { ...was };
    if (note.cargo.senderId === customerId && was.sender && was.sender.name !== newName) {
      now.sender = { ...was.sender, name: newName };
      await change("DeliveryNote", note.id, "sender", was.sender.name ?? null, newName);
    }
    if (note.cargo.receiverId === customerId && was.receiver && was.receiver.name !== newName) {
      now.receiver = { ...was.receiver, name: newName };
      await change("DeliveryNote", note.id, "receiver", was.receiver.name ?? null, newName);
    }
    if (oldMark && mark !== oldMark && was.shippingMark === oldMark) {
      now.shippingMark = mark;
      await change("DeliveryNote", note.id, "shippingMark", oldMark, mark);
    }
    if (now.sender === was.sender && now.receiver === was.receiver && now.shippingMark === was.shippingMark) continue;
    await tx.deliveryNote.update({
      where: { id: note.id },
      data: {
        snapshot: {
          ...now,
          version: (was.version ?? 1) + 1,
          redrawnAt: new Date().toISOString(),
          redrawnBy: actor.name,
        } as unknown as Prisma.InputJsonValue,
      },
    });
  }

  await tx.user.updateMany({ where: { customerId, name: oldName }, data: { name: newName } });

  return mark;
}
