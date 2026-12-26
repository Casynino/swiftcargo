"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, Ban, Banknote, CalendarClock, Download, FileText, Paperclip, SlidersHorizontal, Tag, X } from "lucide-react";

import {
  recordCombinedPayment,
  type MergeState,
} from "@/lib/actions/merge";
import { waiveStorage } from "@/lib/actions/invoices";
import { AskCreditButton } from "@/components/app/ask-for-credit";
import { CreditButton, DiscountDialog, ExchangeRateDialog, MergedCreditButton, RateDialog } from "@/components/app/bill-dialogs";
import { CreditTermsNote } from "@/components/app/credit-terms-note";
import { FormMessage } from "@/components/app/form-message";
import { MergedNotifyButton } from "@/components/app/merged-notify-button";
import { ShortfallNotice } from "@/components/app/shortfall-notice";
import { SubmitButton } from "@/components/app/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { CREDIT_TERMS } from "@/lib/credit-rule";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import { Tx } from "@/components/app/tx";
import { useT } from "@/components/app/locale-provider";
export type MergeBill = {
  invoiceId: string;
  number: string;
  cargoId: string;
  /** A pickup note is already out for this cargo — there is nothing left to
   * release, only money to take. */
  released: boolean;
  /** The bill in dollars, as written. */
  total: number;
  cargo: string;
  description: string;
  container: string | null;
  currency: string;
  /** What is still owed, in the bill's own currency. */
  outstanding: number;
  /** Still owed in whole shillings, exact. Null only on a dollar bill with no rate. */
  outstandingTzs: number | null;
  /** The rate frozen onto this bill. Null only on bills raised without one. */
  rate: number | null;
  /** Storage already on the bill (charged by itself), in the bill's currency. */
  storageOnBill: number;
  /** Days of storage that figure covers. */
  storageDays: number;
  /** For the Edit price dialog. */
  standardRate: number | null;
  appliedRate: number | null;
  cbm: number | null;
  category: string | null;
  /** Has a freight line charged per CBM — the only kind the dialog edits. */
  priced: boolean;
};

export type WaitingBill = {
  invoiceId: string;
  cargo: string;
  description: string;
  claim: string;
};

export type MergeAccount = {
  id: string;
  name: string;
  currency: string;
  kind: "BANK" | "MOBILE_MONEY" | "CASH";
};

/**
 * TWO COLUMNS: WHICH CARGO ON THE LEFT, WHAT ARRIVED ON THE RIGHT.
 *
 * Side by side because the figure being typed and the figure it should match
 * have to be in view at once. Stacked, the clerk ticked bills at the top,
 * scrolled, and typed the amount out of sight of what they had ticked.
 */
export function MergePaymentForm({
  customerId,
  customerName,
  bills,
  waiting,
  accounts,
  combinedBillHref,
  canClear = false,
  canChangeBill = false,
  canChangeRate = false,
  categories = [],
}: {
  customerId: string;
  customerName: string;
  bills: MergeBill[];
  waiting: WaitingBill[];
  accounts: MergeAccount[];
  combinedBillHref: string | null;
  /** May write off a shortfall — the desk that verifies money. */
  canClear?: boolean;
  /** May give a discount or take storage off a bill. */
  canChangeBill?: boolean;
  /** May move the rate the bill was pinned at — the desk that owns the bill. */
  canChangeRate?: boolean;
  /** The rate book's categories, for the Edit price dialog. */
  categories?: { name: string; rate: number }[];
}) {
  /* The bill whose price is being edited, in place — never a trip to the
     invoice and back. */
  const [pricing, setPricing] = useState<MergeBill | null>(null);
  const [state, action] = useActionState<MergeState, FormData>(
    recordCombinedPayment,
    {}
  );

  const canShillings = bills.every(
    (b) => b.currency === "TZS" || (b.rate !== null && b.rate > 1)
  );
  const [pay, setPay] = useState<"TZS" | "USD">(canShillings ? "TZS" : "USD");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [typed, setTyped] = useState<string | null>(null);
  const [transport, setTransport] = useState("");
  const [transportFrom, setTransportFrom] = useState("");
  const [accountId, setAccountId] = useState("");
  const [part, setPart] = useState(false);
  const moneyRef = useRef<HTMLDivElement>(null);
  /* One key per payment: a double press lands once. A fresh one after it
     records, for the next handover. */
  const [submitKey, setSubmitKey] = useState(() => crypto.randomUUID());
  useEffect(() => {
    if (state.ok) setSubmitKey(crypto.randomUUID());
  }, [state]);

  /** A bill's figure in the money being handed over, at its own frozen rate. */
  const inPay = (bill: MergeBill, amount = bill.outstanding) => {
    /* The whole balance is known exactly in shillings; converting the dollar
       figure back would be off by the shillings a cent cannot hold. */
    if (amount === bill.outstanding && bill.outstandingTzs !== null && bill.rate) {
      return pay === "TZS"
        ? bill.outstandingTzs
        : Math.ceil((bill.outstandingTzs / bill.rate) * 100) / 100;
    }
    if (bill.currency === pay || !bill.rate) return amount;
    return pay === "TZS"
      ? Math.ceil(amount * bill.rate)
      : Math.ceil((amount / bill.rate) * 100) / 100;
  };

  const money = (n: number, currency: string = pay) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: currency === "TZS" ? 0 : 2,
      maximumFractionDigits: currency === "TZS" ? 0 : 2,
    }).format(n);

  const ticked = bills.filter((b) => picked.has(b.invoiceId));
  const allocated = ticked.reduce((s, b) => s + inPay(b), 0);
  const inBills = ticked.reduce((s, b) => s + b.outstanding, 0);
  const storageTicked = ticked.filter((b) => b.storageOnBill > 0.005);
  const storageTotal = storageTicked.reduce((s, b) => s + inPay(b, b.storageOnBill), 0);

  const cargo = typed !== null ? Number(typed) || 0 : allocated;
  const fare = Number(transport) || 0;
  const received = cargo + fare;
  const gap = cargo - allocated;
  const lastRate = ticked[ticked.length - 1]?.rate ?? null;
  /* Agreeing to clear one figure is not agreeing to clear the next: any change
     to the amount or the ticks takes the agreement back. */
  const [clearArmed, setClearArmed] = useState(false);
  useEffect(() => {
    setClearArmed(false);
  }, [cargo, pay, picked]);
  const over = gap > (pay === "TZS" ? 0 : 0.001);

  /* PART NOW, THE GOODS NOW, THE REST IN TEN DAYS.

     Offered only on a part payment, and only once this payment brings what has
     been paid on the ticked bills to at least half of them — counted across
     all of them together. The figures here are for the desk to read; the
     server counts the half again from verified money before anything leaves. */
  const billedInPay = ticked.reduce((s, b) => s + inPay(b, b.total), 0);
  const owedAfter = Math.max(allocated - cargo, 0);
  const paidAfter = billedInPay - owedAfter;
  const halfInPay = (billedInPay * CREDIT_TERMS.minPaidPercent) / 100;
  const held = ticked.filter((b) => !b.released);
  const partPayment = held.length > 0 && cargo > 0 && gap < -(pay === "TZS" ? 0 : 0.001);
  const halfReached = partPayment && paidAfter >= halfInPay;
  const [creditArmed, setCreditArmed] = useState(false);
  /* Asked for with the Release on credit button and kept while the amount is
     typed over — a customer may pay more than the half. Ticking other bills
     or changing the money changes the figure it was asked on, so those take
     it back. */
  useEffect(() => {
    setCreditArmed(false);
  }, [pay, picked]);
  /* What must be handed over now for the goods to go: half of the ticked
     bills, less whatever has already landed on them. Rounded up — a figure
     rounded down would leave the customer a shilling short of the half. */
  const paidBefore = billedInPay - allocated;
  const payFirstRaw = Math.max(halfInPay - paidBefore, 0);
  const payFirst = pay === "TZS" ? Math.ceil(payFirstRaw) : Math.ceil(payFirstRaw * 100) / 100;
  const usePayFirst = () => {
    setCreditArmed(true);
    /* A part payment already typed that reaches the half is kept as typed. */
    if (!halfReached) setTyped(String(payFirst));
  };

  /* One rate across every bill is worth saying as a figure; several are said
     as a rule, so nobody reads one number as the rate for all of them. */
  const rates = [...new Set(bills.map((b) => b.rate).filter((r) => r && r > 1))];
  const cross = bills.some((b) => b.currency !== pay);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const accountsHere = useMemo(
    () => accounts.filter((a) => a.currency === pay),
    [accounts, pay]
  );
  const fareAccounts = accountsHere.filter(
    (a) => a.kind === "CASH" || a.kind === "MOBILE_MONEY"
  );

  /* Finance records money; Support hands a claim up. Same form, and the words
     say which of the two is happening. */
  const crediting = creditArmed && halfReached;
  const verb = crediting
    ? canClear
      ? "Record & release"
      : "Send & ask for credit"
    : canClear
      ? "Record"
      : "Send to Finance";
  const label = received > 0
    ? ticked.length === 0
      ? `${verb} · ${money(received)} · tick the cargo first`
      : crediting
        ? /* Short enough for one line on a phone; the count is in the list above. */
          `${verb} · ${money(received)}`
        : `${verb} · ${money(received)} · ${ticked.length} cargo`
    : `${verb} · tick the cargo it covers`;

  /* One bill ticked: everything done to that bill sits beside the money, the
     way the cargo page has it. */
  const only = ticked.length === 1 ? ticked[0] : null;
  const router = useRouter();
  const [dialog, setDialog] = useState<"discount" | "fx" | null>(null);

  /* A payment that just cleared every bill leaves nothing left to tick — but
     the confirmation still has to stand, so this only shows the settled state
     when nothing just happened. */
  if (bills.length === 0 && waiting.length === 0 && !state.ok) {
    return (
      <div className="rounded-xl border bg-card px-5 py-12 text-center">
        <p className="font-medium">{t(null, "Every bill is settled")}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(null, "Nothing on this customer is waiting to be paid.")}
        </p>
      </div>
    );
  }

  const partToggle = (
          <button
            type="button"
            onClick={() => {
              setPart((v) => !v);
              setTyped(part ? null : typed);
            }}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-sm transition-colors",
              part
                ? "border-brand/40 bg-brand/10 text-brand"
                : "bg-card hover:bg-secondary"
            )}
          >
            <SlidersHorizontal className="size-3.5" />
            {part ? <Tx>{"Pay them in full"}</Tx> : <Tx>{"They are paying part of a bill"}</Tx>}
          </button>
  );

  const creditPanel =
    creditArmed && held.length > 0 && allocated > 0 ? (
            <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/[0.06] px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-semibold">
                  {canClear ? <Tx>Release on credit</Tx> : <Tx>Ask for credit</Tx>}
                </p>
                {/* Changing one's mind is one press: the amount goes back to
                    everything the ticked bills owe and the release is dropped. */}
                <button
                  type="button"
                  onClick={() => {
                    setCreditArmed(false);
                    setTyped(null);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="size-3.5" />
                  <Tx>Cancel credit</Tx>
                </button>
              </div>
              <dl className="tnum space-y-1 text-sm">
                {/* Two figures, each said once: what is handed over today — the
                    amount in the box above — and what is left for the ten days.
                    The minimum is named only when the amount falls short of it. */}
                <div className="flex items-baseline justify-between gap-3">
                  <dt>
                    <Tx>Pay today</Tx>
                  </dt>
                  <dd className={cn("font-bold", cargo >= payFirst ? "text-success" : "text-destructive")}>{money(cargo)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                  <dt>
                    <Tx values={[String(CREDIT_TERMS.days)]}>{"Balance in {0} days"}</Tx>
                  </dt>
                  <dd className="font-semibold">{money(owedAfter)}</dd>
                </div>
              </dl>
              {cargo < payFirst ? (
                <p className="tnum text-xs font-medium text-destructive">
                  <Tx values={[money(Math.ceil(payFirst - cargo))]}>{"Not half yet — add {0} more."}</Tx>
                </p>
              ) : null}
              <CreditTermsNote />
            </div>
          ) : null;

  return (
    <form
      action={action}
      className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,440px)]"
    >
      {pricing ? (
        <RateDialog
          invoiceId={pricing.invoiceId}
          standardRate={pricing.standardRate}
          appliedRate={pricing.appliedRate}
          cbm={pricing.cbm}
          category={pricing.category}
          categories={categories}
          onClose={() => setPricing(null)}
          onSaved={() => {
            setTyped(null);
            router.refresh();
          }}
        />
      ) : null}
      <input type="hidden" name="customerId" value={customerId} />
      <input type="hidden" name="currency" value={pay} />
      <input type="hidden" name="cargoAmount" value={cargo || ""} />
      <input type="hidden" name="idempotencyKey" value={submitKey} />
      {[...picked].map((id) => (
        <input key={id} type="hidden" name="invoiceIds" value={id} />
      ))}

      {/* Same spot the reminder button always sat in — now it composes the
          merged notice instead of the flat "you owe X" one, once there is a
          merged notice to send. */}
      {ticked.length >= 2 ? (
        <div className="col-span-full -mt-2 flex justify-end">
          <MergedNotifyButton invoiceIds={ticked.map((b) => b.invoiceId)} />
        </div>
      ) : null}

      {/* LEFT: the job. Which cargo is this customer paying for. */}
      {/* Clipped, not overflow-hidden: a hidden box is its own scroller and the
          bar inside it could then never hold to the bottom of the screen. */}
      <section className="min-w-0 overflow-clip rounded-xl border bg-card shadow-soft">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <div>
            <h2 className="font-semibold"><Tx>Which cargo are they paying for?</Tx></h2>
            <p className="text-xs text-muted-foreground">
              <Tx>Tick everything this payment covers.</Tx>
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setPicked(
                picked.size === bills.length
                  ? new Set()
                  : new Set(bills.map((b) => b.invoiceId))
              );
              setTyped(null);
            }}
            className="rounded-full border px-3 py-1.5 text-xs font-semibold hover:bg-secondary"
          >
            {picked.size === bills.length && bills.length > 0 ? <Tx>{"Clear"}</Tx> : <Tx>{"Select all"}</Tx>}
          </button>
        </header>

        {bills.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted-foreground">
            <Tx>Nothing here can be paid for right now.</Tx>
          </p>
        ) : (
          <ul className="divide-y">
            {bills.map((bill) => {
              const on = picked.has(bill.invoiceId);
              return (
                <li key={bill.invoiceId}>
                  {/* The whole row is the target — a 16px box is not a thing
                      to aim at on a counter tablet. */}
                  <label
                    className={cn(
                      "flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-secondary/40",
                      on && "bg-brand/[0.05]"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => {
                        toggle(bill.invoiceId);
                        setTyped(null);
                      }}
                      className="size-5 shrink-0 rounded"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {bill.cargo}{" "}
                        <span className="font-normal text-muted-foreground">
                          <Tx>{bill.description}</Tx>
                        </span>
                      </span>
                      <span className="tnum block text-xs text-muted-foreground">
                        {bill.number}
                        {bill.container ? ` · ${bill.container}` : ""}
                      </span>
                      {/* Part of the figure to the right, named so the desk
                          knows what it can take off. */}
                      {bill.storageOnBill > 0.005 ? (
                        <span className="mt-0.5 block text-[11px] font-medium text-warning">
                          <Tx>Includes</Tx> {money(inPay(bill, bill.storageOnBill))} <Tx>storage ·</Tx>{" "}
                          {bill.storageDays} <Tx>{bill.storageDays === 1 ? "day" : "days"}</Tx>
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="tnum block text-sm font-bold">
                        {money(inPay(bill))}
                      </span>
                      {bill.currency !== pay ? (
                        <span className="tnum block text-[11px] text-muted-foreground">
                          {money(bill.outstanding, bill.currency)}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  {canChangeBill && bill.priced ? (
                    <div className="px-5 pb-3 pl-[3.25rem]">
                      <button
                        type="button"
                        onClick={() => setPricing(bill)}
                        className="inline-flex items-center gap-1 text-xs text-brand hover:underline"
                      >
                        <Tx>Edit price — category, CBM or rate</Tx>
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {/* Shown, not tickable: a payment is already waiting on Finance for
            these, and taking a second is how a customer pays twice. */}
        {waiting.length > 0 ? (
          <ul className="divide-y border-t bg-secondary/20">
            {waiting.map((w) => (
              <li key={w.invoiceId} className="flex items-center gap-3 px-5 py-3 opacity-80">
                <span className="size-5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {w.cargo}{" "}
                    <span className="font-normal text-muted-foreground">
                      <Tx>{w.description}</Tx>
                    </span>
                  </span>
                  <span className="block text-[11px] font-medium text-warning">
                    <Tx>Payment submitted ·</Tx> {<Tx>{w.claim}</Tx>} <Tx>— waiting for Finance to verify</Tx>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        <footer
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 border-t bg-secondary/20 px-5 py-3",
            ticked.length > 0 &&
              "max-xl:sticky max-xl:bottom-0 max-xl:z-20 max-xl:flex-nowrap max-xl:bg-background max-xl:py-2.5 max-lg:bottom-[calc(3.5rem+env(safe-area-inset-bottom))]"
          )}
        >
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{picked.size} <Tx>selected</Tx></p>
            <p className="tnum text-lg font-bold">{money(allocated)}</p>
            {storageTotal > 0.005 ? (
              <p className="text-[11px] font-medium text-warning">
                <Tx>Includes</Tx> {money(storageTotal)} <Tx>storage</Tx>
              </p>
            ) : null}
            {cross && ticked.length > 0 ? (
              <p className="tnum text-xs text-muted-foreground">
                {money(inBills, ticked[0].currency)}
              </p>
            ) : null}
          </div>
          {/* Below the two columns the money form is under the whole list. The
              bar stays in reach while the cargo is ticked, and one press goes
              to the form, where credit and the rest are at the top. */}
          {ticked.length > 0 ? (
            <button
              type="button"
              onClick={() => moneyRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg bg-brand px-3 text-sm font-semibold text-brand-foreground xl:hidden"
            >
              <Banknote className="size-4 shrink-0" />
              <Tx>Record payment</Tx>
            </button>
          ) : null}
          <div className="contents max-xl:hidden">{partToggle}</div>
        </footer>
        <div className="border-t px-5 py-3 xl:hidden">{partToggle}</div>

        {canChangeBill && storageTicked.length > 0 ? (
          <RemoveStorage
            key={storageTicked.map((b) => b.invoiceId).join(",")}
            invoiceIds={storageTicked.map((b) => b.invoiceId)}
            label={money(storageTotal)}
            onDone={() => {
              setTyped(null);
              router.refresh();
            }}
          />
        ) : null}

        {part ? (
          <p className="border-t px-5 py-2 text-xs text-muted-foreground">
            <Tx>Type what arrived in Cargo charge. The oldest ticked bill is settled
            first; whatever is short stays owing on the last one.</Tx>
          </p>
        ) : null}

        {combinedBillHref ? (
          <div className="border-t px-5 py-3">
            <a
              href={combinedBillHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 text-xs font-medium text-brand hover:underline"
            >
              <FileText className="size-3.5" />
              <Tx>Download the combined bill for all</Tx> {bills.length + waiting.length}{" "}
              <Tx>consignments</Tx>
            </a>
          </div>
        ) : null}
      </section>

      {/* RIGHT: the money, pre-filled from what was ticked. Sticky so a long
          cargo list does not scroll the button away. */}
      <div ref={moneyRef} className="min-w-0 scroll-mt-24 space-y-4 xl:sticky xl:top-4">
        <section className="space-y-4 rounded-xl border bg-card p-5 shadow-soft">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">
              {canClear ? <><Tx values={[String(customerName)]}>{"What arrived from {0}"}</Tx></> : <><Tx values={[String(customerName.split(" ")[0])]}>{"What {0} says they sent"}</Tx></>}
            </h2>
            {canShillings ? (
              <div className="inline-flex rounded-full border p-0.5">
                {(["TZS", "USD"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => {
                      setPay(option);
                      /* Every figure just changed unit — a total or fare typed
                         in the old one would now mean something else. */
                      setTyped(null);
                      setTransport("");
                      setTransportFrom("");
                      setAccountId("");
                    }}
                    className={cn(
                      "rounded-full px-3 py-1 text-xs font-semibold transition-colors",
                      pay === option
                        ? "bg-brand text-brand-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    <Tx>Paid in</Tx> {option}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {cross ? (
            <p className="rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-xs text-muted-foreground">
              {rates.length === 1
                ? <><Tx values={[String(rates[0]!.toLocaleString())]}>{"At {0} — the rate on these bills, not today's."}</Tx></>
                : <Tx>{"Each bill converted at the rate frozen onto it when it was raised — not today's."}</Tx>}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5 max-xl:[order:-3]">
              <Label htmlFor="cargoShown"><Tx>Cargo charge (</Tx>{pay})</Label>
              <Input
                id="cargoShown"
                type="number"
                min="0"
                step={pay === "TZS" ? "1" : "0.01"}
                className="h-11"
                value={typed ?? (allocated > 0 ? String(allocated) : "")}
                onChange={(e) =>
                  setTyped(e.target.value === "" ? null : e.target.value)
                }
              />
              {typed !== null ? (
                <p className="text-xs text-muted-foreground"><Tx>Typed by you.</Tx></p>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3 sm:contents">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="transport" className="max-sm:text-xs"><Tx>Transport they added</Tx></Label>
              <Input
                id="transport"
                name="transport"
                type="number"
                min="0"
                step={pay === "TZS" ? "1" : "0.01"}
                className="h-11"
                value={transport}
                onChange={(e) => setTransport(e.target.value)}
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="transportAccountId" className="max-sm:text-xs"><Tx>Transport settled from</Tx></Label>
              {/* Greyed until there is a fare — a disabled field is not sent,
                  so nothing is asked for when there is nothing to pay. */}
              <NativeSelect
                id="transportAccountId"
                name="transportAccountId"
                className="h-11 disabled:opacity-50"
                disabled={!(fare > 0)}
                required={fare > 0}
                value={transportFrom}
                onChange={(e) => setTransportFrom(e.target.value)}
              >
                <option value="" disabled>
                  <Tx>Cash or the Lipa number</Tx>
                </option>
                {fareAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {<Tx>{a.name}</Tx>}
                  </option>
                ))}
              </NativeSelect>
            </div>
            </div>

            {/* Under the amount it changes, where a phone still shows both. */}
            <div className="empty:hidden max-xl:[order:-2] sm:col-span-2 xl:hidden">{creditPanel}</div>

            <div className="min-w-0 space-y-1.5 max-xl:[order:-1]">
              <Label htmlFor="accountId"><Tx>Where did it land?</Tx></Label>
              <NativeSelect
                id="accountId"
                name="accountId"
                className="h-11"
                required
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              >
                <option value="" disabled>
                  <Tx>Choose the account</Tx>
                </option>
                {accountsHere.map((a) => (
                  <option key={a.id} value={a.id}>
                    {<Tx>{a.name}</Tx>}
                  </option>
                ))}
              </NativeSelect>
            </div>

            {/* Several ticked and Finance at the desk: the goods can go on
                credit from here, all of them on one reason, without opening
                each consignment in turn. */}
            {!only && held.length > 0 && payFirst > 0 ? (
              <div className={cn("max-xl:[order:-4] sm:col-span-2", creditArmed && "hidden")}>
                <button
                  type="button"
                  onClick={usePayFirst}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm font-medium transition-colors hover:bg-secondary"
                >
                  <CalendarClock className="size-4" />
                  {canClear ? <Tx>Release on credit</Tx> : <Tx>Ask for credit</Tx>}
                </button>
              </div>
            ) : !only && held.length > 0 && canClear ? (
              <div className="max-xl:[order:-4] sm:col-span-2">
                <MergedCreditButton
                  cargo={ticked.map((b) => ({ cargoId: b.cargoId, reference: b.cargo }))}
                  customer={customerName}
                  amountLabel={money(allocated)}
                />
              </div>
            ) : null}
            {only ? (
              <div className="space-y-2 max-xl:[order:-4] sm:col-span-2">
                <div className="flex flex-wrap gap-2">
                  <a
                    href={`/app/finance/invoices/${only.invoiceId}`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium hover:bg-secondary"
                  >
                    <FileText className="size-4" />
                    <Tx>Open invoice</Tx>
                  </a>
                  <a
                    href={`/app/finance/invoices/${only.invoiceId}/pdf`}
                    download
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium hover:bg-secondary"
                  >
                    <Download className="size-4" />
                    <Tx>Download</Tx>
                  </a>
                  {!only.released && payFirst > 0 ? (
                    /* Half is not in yet: fill the half into the amount and
                       arm the release, rather than open a box that can only
                       say "pay first". */
                    <button
                      type="button"
                      onClick={usePayFirst}
                      className={cn("inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium transition-colors hover:bg-secondary max-xl:order-first", creditArmed && "hidden")}
                    >
                      <CalendarClock className="size-4" />
                      {canClear ? <Tx>Release on credit</Tx> : <Tx>Ask for credit</Tx>}
                    </button>
                  ) : canClear ? (
                    <CreditButton
                      cargoId={only.cargoId}
                      cargoReference={only.cargo}
                      customer={customerName}
                      invoiceNumber={only.number}
                      amountLabel={only.outstandingTzs !== null ? `TZS ${only.outstandingTzs.toLocaleString("en-US")}` : `USD ${only.outstanding.toFixed(2)}`}
                      onCredit={only.released}
                    />
                  ) : only.released ? null : (
                    <AskCreditButton
                      invoiceId={only.invoiceId}
                      invoiceNumber={only.number}
                      cargoReference={only.cargo}
                      customer={customerName}
                      owedLabel={only.outstandingTzs !== null ? `TZS ${only.outstandingTzs.toLocaleString("en-US")}` : `USD ${only.outstanding.toFixed(2)}`}
                    />
                  )}
                </div>
                {canChangeBill ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                    <button type="button" onClick={() => setDialog("discount")} className="inline-flex items-center gap-1.5 text-brand hover:underline">
                      <Tag className="size-3.5" />
                      <Tx>Give a discount</Tx>
                    </button>
                    {canChangeRate ? (
                      <button type="button" onClick={() => setDialog("fx")} className="inline-flex items-center gap-1.5 text-brand hover:underline">
                        <ArrowLeftRight className="size-3.5" />
                        <Tx>Change the rate</Tx>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {dialog === "discount" ? (
                  <DiscountDialog
                    invoiceId={only.invoiceId}
                    total={only.total}
                    rate={only.rate}
                    onClose={() => setDialog(null)}
                    onSaved={() => {
                      setTyped(null);
                      router.refresh();
                    }}
                  />
                ) : null}
                {dialog === "fx" ? (
                  <ExchangeRateDialog
                    invoiceId={only.invoiceId}
                    total={only.total}
                    current={only.rate}
                    onClose={() => setDialog(null)}
                    onSaved={() => {
                      setTyped(null);
                      router.refresh();
                    }}
                  />
                ) : null}
              </div>
            ) : null}

            <label className="flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-warning/40 bg-warning/[0.06] px-3 py-2.5 text-sm sm:col-span-2">
              <Paperclip className="size-4 shrink-0 text-warning" />
              <span className="font-medium text-warning"><Tx>Proof</Tx></span>
              <input
                type="file"
                name="proof"
                accept="image/*,application/pdf"
                className="min-w-0 flex-1 text-xs file:mr-3 file:rounded file:border-0 file:bg-warning/15 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-warning"
              />
            </label>
          </div>

          {fare > 0 ? (
            <dl className="tnum space-y-1 rounded-lg border px-3 py-2 text-xs">
              <div className="flex justify-between">
                <dt className="text-muted-foreground"><Tx>Cargo charge</Tx></dt>
                <dd>{money(cargo)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground"><Tx>Transport they added</Tx></dt>
                <dd>{money(fare)}</dd>
              </div>
              <div className="flex justify-between border-t pt-1 font-semibold">
                <dt><Tx>They sent</Tx></dt>
                <dd>{money(received)}</dd>
              </div>
            </dl>
          ) : null}

          {/* More than is owed is taken as it arrived and named for what it is.
              There is nothing to decide here, so nothing to tick: the whole
              amount is recorded and nothing is held as credit. */}
          {ticked.length > 0 && over ? (
            <p className="rounded-md border border-warning/40 bg-warning/[0.06] px-3 py-2 text-sm font-semibold">
              <Tx>Overpaid</Tx> {money(gap)}
            </p>
          ) : null}
          {/* On credit the part not paid is not a shortfall to clear: it is the
              balance the customer has ten days for, and the panel below says
              so. Offering to clear it beside the release would write off the
              very amount being lent. */}
          {ticked.length > 0 && cargo > 0 && gap < -(pay === "TZS" ? 0 : 0.001) && !creditArmed ? (
            <ShortfallNotice
              gapTzs={pay === "TZS" ? -gap : lastRate ? Math.round(-gap * lastRate) : 0}
              gapUsd={pay === "USD" ? -gap : lastRate ? Math.round((-gap / lastRate) * 100) / 100 : null}
              canClear
              decides={canClear}
              armed={clearArmed}
              onArmedChange={setClearArmed}
              billNumber={ticked[ticked.length - 1]?.number}
            />
          ) : null}

          {/* Shown only once the desk asks for it. The same form becomes the
              payment that earns the release: the half is filled in, more can
              be typed over it, and the figures follow what is typed. */}
          {crediting ? <input type="hidden" name="releaseOnCredit" value="1" /> : null}
          <div className="contents max-xl:hidden">{creditPanel}</div>

          <FormMessage error={state.error} ok={state.ok} />
        </section>

        <SubmitButton
          className="h-auto min-h-11 w-full whitespace-normal py-2 text-center leading-snug"
          disabled={ticked.length === 0 || cargo <= 0 || (creditArmed && partPayment && !halfReached)}
        >
          <Banknote className="mr-2 size-4 shrink-0" />
          {<Tx>{label}</Tx>}
        </SubmitButton>
      </div>
    </form>
  );
}

/**
 * TAKE THE STORAGE OFF, ALL AT ONCE.
 *
 * Storage is on the bill by itself; the desk decides when a customer is let
 * off it. One press covers every ticked bill, with one reason, and the bills
 * are then left alone by the nightly charge.
 */
function RemoveStorage({
  invoiceIds,
  label,
  onDone,
}: {
  invoiceIds: string[];
  label: string;
  onDone: () => void;
}) {
  const say = useT();
  const [open, setOpen] = useState(false);
  const [state, action, pending] = useActionState<{ error?: string; ok?: string }, FormData>(
    waiveStorage,
    {}
  );
  /* Once per answer. onDone is a new function every render of the form, and
     re-running on it would refresh the page in a loop. */
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (state.ok) {
      setOpen(false);
      done.current();
    }
  }, [state]);

  const bills = invoiceIds.length === 1 ? "this bill" : `${invoiceIds.length} bills`;

  return (
    <div className="border-t px-5 py-3">
      {open ? (
        <form action={action} className="space-y-2">
          {invoiceIds.map((id) => (
            <input key={id} type="hidden" name="invoiceId" value={id} />
          ))}
          <p className="text-xs font-medium">
            <Tx>Take</Tx> {<Tx>{label}</Tx>} <Tx>of storage off</Tx> {bills}<Tx>? It will not be charged again.</Tx>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              name="reason"
              required
              maxLength={300}
              autoFocus
              placeholder={say("Why — e.g. agreed with the manager")}
              className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-xs"
            />
            <button
              type="submit"
              disabled={pending}
              className="inline-flex h-8 items-center gap-1.5 rounded-full bg-destructive px-3 text-xs font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
            >
              <Ban className="size-3.5" />
              {pending ? <Tx>{"Removing…"}</Tx> : <Tx>{"Remove storage"}</Tx>}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-8 rounded-full px-3 text-xs text-muted-foreground hover:text-foreground"
            >
              <Tx>Keep it</Tx>
            </button>
          </div>
          {state.error ? <p role="alert" className="text-xs text-destructive">{state.error}</p> : null}
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {<Tx>{label}</Tx>} <Tx>of storage is on</Tx> {bills}<Tx>, charged after the free days.</Tx>
          </p>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-destructive/40 px-3 text-xs font-medium text-destructive hover:bg-destructive/10"
          >
            <Ban className="size-3.5" />
            <Tx>Remove storage ·</Tx> {<Tx>{label}</Tx>}
          </button>
        </div>
      )}
      {state.ok ? <p role="status" className="mt-1 text-xs text-success">{state.ok}</p> : null}
    </div>
  );
}
