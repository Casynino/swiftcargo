"use client";

import { useState, useTransition } from "react";
import { MessageCircle } from "lucide-react";

import { getMergedNotifyMessage } from "@/lib/actions/merged-payment";
import { logCustomerContact } from "@/lib/actions/messages";
import { whatsappLink } from "@/lib/whatsapp-link";
import { Tx } from "@/components/app/tx";

/**
 * "NOTIFY ON WHATSAPP", FOR WHATEVER IS CURRENTLY TICKED.
 *
 * Sent before the money moves — every ticked bill, the combined total, and
 * "Haijalipwa" until it is not. The message has to reflect what is ticked at
 * the moment of the click, so unlike the ordinary `WhatsAppButton` this cannot
 * open the chat from the click itself: it opens a blank tab synchronously
 * (still inside the click, so no popup blocker touches it) and points that tab
 * at WhatsApp once the message comes back.
 */
export function MergedNotifyButton({
  invoiceIds,
  iconOnly = false,
  label = "Notify on WhatsApp",
}: {
  invoiceIds: string[];
  /** A square in a row of squares, when it sits in a table's action column. */
  iconOnly?: boolean;
  label?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const onClick = () => {
    setError(null);
    const win = window.open("", "_blank");
    startTransition(async () => {
      const result = await getMergedNotifyMessage(invoiceIds);
      if (!result.ok) {
        win?.close();
        setError(result.error);
        return;
      }
      if (!result.phone) {
        win?.close();
        setError("This customer has no WhatsApp number on file.");
        return;
      }
      if (win) {
        win.location.href = whatsappLink(result.phone, result.message);
      }
      const body = new FormData();
      body.set("invoiceId", result.invoiceId);
      body.set("kind", "payment.reminder");
      body.set("channel", "WHATSAPP");
      body.set("body", result.message);
      await logCustomerContact({}, body);
    });
  };

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        title={error ?? label}
        aria-label={iconOnly ? label : undefined}
        className={
          iconOnly
            ? "focus-ring inline-flex size-9 items-center justify-center rounded-md border border-success/40 text-success transition-colors hover:bg-success/10 disabled:opacity-50"
            : "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold hover:bg-secondary disabled:opacity-50"
        }
      >
        {iconOnly ? (
          <MessageCircle className={pending ? "size-4 animate-pulse" : "size-4"} />
        ) : (
          <>
            <MessageCircle className="size-3.5" />
            {pending ? <Tx>{"Preparing…"}</Tx> : <Tx>{label}</Tx>}
          </>
        )}
      </button>
      {error ? <span className="text-[11px] text-destructive">{error}</span> : null}
    </span>
  );
}
