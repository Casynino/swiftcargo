"use client";

import { Tx } from "@/components/app/tx";
import { CREDIT_TERMS } from "@/lib/credit-rule";
import { cn } from "@/lib/utils";

/**
 * The terms of a release on credit, said the same way wherever the goods can
 * be let go — the desk reads them out to the customer from this line, so it
 * must never say one thing on one screen and another on the next.
 */
export function CreditTermsNote({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs text-muted-foreground", className)}>
      <Tx values={[String(CREDIT_TERMS.minPaidPercent), String(CREDIT_TERMS.days), String(CREDIT_TERMS.latePercent)]}>
        {"The customer pays {0}% or more today and takes the cargo. The balance is due within {1} days. After that, {2}% of the unpaid balance is added every week until it is paid."}
      </Tx>
    </p>
  );
}
