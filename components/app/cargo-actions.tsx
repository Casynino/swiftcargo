"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  Ban,
  CalendarClock,
  CalendarDays,
  Download,
  FileText,
  Paperclip,
  QrCode,
  Scale,
  Tag,
  Wallet,
  X,
} from "lucide-react";

import { recordCombinedPayment, type MergeState } from "@/lib/actions/merge";
import { issuePickupNote } from "@/lib/actions/pickup-notes";
import { verifyPayment } from "@/lib/actions/payments";
import {
  CreditButton,
  DiscountDialog,
  ExchangeRateDialog,
  RateDialog,
} from "@/components/app/bill-dialogs";
import { AskCreditButton } from "@/components/app/ask-for-credit";
import { CreditTermsNote } from "@/components/app/credit-terms-note";
import { GenerateInvoiceButton } from "@/components/app/finance-forms";
import { FormMessage } from "@/components/app/form-message";
import { ShortfallNotice } from "@/components/app/shortfall-notice";
import { SubmitButton } from "@/components/app/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { CREDIT_TERMS } from "@/lib/credit-rule";
import { cn } from "@/lib/utils";

import { useT } from "@/components/app/locale-provider";
import { Tx } from "@/components/app/tx";
export type CargoBill = {
  id: string;
  number: string;
  status: string;
  /** Dollars, as the bill is written. */
  total: number;
  outstanding: number;
  /** Whole shillings. Null only on a dollar bill with no rate. */
  outstandingTzs: number | null;
  rate: number | null;
  standardRate: number | null;
  appliedRate: number | null;
  cbm: number | null;
  /** The cargo's category when the bill has one freight line; undefined when
      the bill has several and is changed line by line on the bill. */
  category?: string | null;
  /** A payment already waiting on Finance for this bill. */
  pending: boolean;
  /** Which one, so Finance can confirm it where it stands. */
  pendingPaymentId?: string | null;
  /** Asked for with the waiting payment: written off if it is confirmed. */
  pendingClearing?: string | null;
};

export type CargoAccount = {
  id: string;
  name: string;
  currency: string;
  kind: "BANK" | "MOBILE_MONEY" | "CASH";
};

type Props = {
  cargoId: string;
  cargoReference: string;
  customerId: string;
  customerName: string;
  /** Composed on the server; null when there is no number to message. */
  notify: ReactNode;
  bill: CargoBill | null;
  /** "No storage fee · 5 free days left" — the storage question, in a line. */
  storageLine: string | null;
  accounts: CargoAccount[];
  canPay: boolean;
  /** Finance: confirms the payment, releases on credit, issues the note. */
  canDecide: boolean;
  canChangeBill: boolean;
  /** The rate pinned on a bill belongs to the desk that owns the bill, not to
      every desk that quotes it: moving it moves what is owed in shillings. */
  canChangeRate: boolean;
  /** The rate book's categories, for the price dialog. */
  categories?: { name: string; rate: number }[];
  canOpenBill: boolean;
  atDar: boolean;
  /**
   * Counted at Dar with no container on record, unbilled, and the viewer may
   * raise a bill. Such cargo never appears in a container's pricing, so its
   * bill is raised from here or not at all.
   */
  raiseBill?: boolean;
  pickupNote: { id: string; number: string; status: string; onCredit: boolean } | null;
};

const fmt = (n: number, currency: string) =>
  `${currency} ${n.toLocaleString("en-US", {
    minimumFractionDigits: currency === "TZS" ? 0 : 2,
    maximumFractionDigits: currency === "TZS" ? 0 : 2,
  })}`;

/**
 * EVERYTHING DONE WITH THIS CONSIGNMENT, IN ONE PANEL.
 *
 * Tell the customer, take the money (or release it on credit), hand over the
 * bill, write the pickup note — in the order they happen, each block shown by
 * permission, so every desk reading the page is looking at the same column.
 */
export function CargoActions(props: Props) {
  const tx = useT();
  const { bill } = props;
  const settled = bill ? bill.outstanding <= 0 && (bill.outstandingTzs ?? 0) <= 0 : false;
  const payable = bill && bill.status !== "DRAFT" && bill.status !== "CANCELLED";

  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="text-sm font-semibold">{tx("Actions")}</h2>
        {<Tx>{props.notify}</Tx>}
      </div>
      <div className="divide-y">
        {payable && props.canPay ? <PaymentPanel {...props} bill={bill!} settled={settled} /> : null}
        {props.canOpenBill ? <BillPanel bill={bill} atDar={props.atDar} cargoId={props.cargoId} raiseBill={props.raiseBill ?? false} /> : null}
        <PickupPanel {...props} settled={settled} />
      </div>
    </section>
  );
}

function PaymentPanel(props: Props & { bill: CargoBill; settled: boolean }) {
  const tx = useT();
  const { bill } = props;
  const [state, action] = useActionState<MergeState, FormData>(recordCombinedPayment, {});
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [open, setOpen] = useState(true);
  const [currency, setCurrency] = useState<"TZS" | "USD">(bill.outstandingTzs !== null ? "TZS" : "USD");
  const [typed, setTyped] = useState<string | null>(null);
  const [transport, setTransport] = useState("");
  const [transportFrom, setTransportFrom] = useState("");
  const [accountId, setAccountId] = useState("");
  const [dated, setDated] = useState(false);
  const [clearArmed, setClearArmed] = useState(false);
  const [dialog, setDialog] = useState<"discount" | "rate" | "fx" | null>(null);

  useEffect(() => {
    if (state.ok) {
      setKey(crypto.randomUUID());
      setTyped(null);
      setTransport("");
    }
  }, [state]);

  const rate = bill.rate;
  const owed =
    currency === "TZS"
      ? (bill.outstandingTzs ?? 0)
      : bill.outstandingTzs !== null && rate
        ? Math.ceil((bill.outstandingTzs / rate) * 100) / 100
        : bill.outstanding;
  const shown = typed ?? (owed > 0 ? String(owed) : "");
  const cargo = Number(shown.replace(/,/g, "")) || 0;
  const fare = Number(transport) || 0;
  const over = cargo > owed;
  useEffect(() => {
    setClearArmed(false);
  }, [cargo, currency]);

  /* TAKING THE GOODS ON CREDIT IS A PAYMENT FIRST.

     "Release on credit" does not open a question; it turns this same form
     into the payment that earns the release: the amount becomes the half
     still missing (the desk may type more — some customers pay more), the
     account and the proof are chosen as for any payment, and one press
     records the money and lets the goods go. The figures are for reading out;
     the server counts the half again from verified money. */
  const [onCredit, setOnCredit] = useState(false);
  const billed = currency === "TZS" ? (rate ? Math.round(bill.total * rate) : owed) : bill.total;
  const halfRaw = Math.max((billed * CREDIT_TERMS.minPaidPercent) / 100 - (billed - owed), 0);
  const payFirst = currency === "TZS" ? Math.ceil(halfRaw) : Math.ceil(halfRaw * 100) / 100;
  const halfIn = cargo >= payFirst;
  const leftAfter = Math.max(owed - cargo, 0);
  const releasing = onCredit && cargo > 0 && cargo < owed;
  useEffect(() => {
    if (state.ok) setOnCredit(false);
  }, [state]);
  const eligible = props.accounts.filter((a) => a.currency === currency);
  const fareAccounts = eligible.filter((a) => a.kind !== "BANK");

  /* The shillings are what is counted out at the desk, so they lead; the
     dollars of the bill sit under them. Side by side they broke in the middle
     of a figure on a phone. */
  const owedLead = bill.outstandingTzs !== null ? fmt(bill.outstandingTzs, "TZS") : fmt(bill.outstanding, "USD");
  const owedUnder = bill.outstandingTzs !== null ? fmt(bill.outstanding, "USD") : null;

  const settles =
    rate && cargo > 0
      ? currency === "TZS"
        ? `TZS ${cargo.toLocaleString("en-US")} settles USD ${(cargo / rate).toFixed(2)} at ${rate.toLocaleString("en-US")}.`
        : `USD ${cargo.toFixed(2)} settles TZS ${Math.round((Math.round(cargo * 100) * rate) / 100).toLocaleString("en-US")} at ${rate.toLocaleString("en-US")}.`
      : null;

  const corrections = props.canChangeBill ? (
    <>
      <button type="button" onClick={() => setDialog("discount")} className="flex items-center gap-1.5 text-xs text-brand hover:underline">
        <Tag className="size-3.5" />
        {tx("Give a discount")}
      </button>
      {bill.cbm ? (
        <button type="button" onClick={() => setDialog("rate")} className="flex items-center gap-1.5 text-xs text-brand hover:underline">
          <Scale className="size-3.5" />
          {tx("Edit price — category, CBM or rate")}
        </button>
      ) : null}
    </>
  ) : null;

  /* Said once and shown in one of two places: beside Confirm on a computer, at
     the top of the form on a phone, where the end of the form is a scroll away. */
  const creditButton =
    onCredit || (props.pickupNote && props.pickupNote.status !== "CANCELLED") ? null : payFirst > 0 ? (
                /* Half is not in yet: the button turns the form above into the
                   payment for it instead of opening a box that could only say
                   "pay first". */
                <button
                  type="button"
                  onClick={() => {
                    setOnCredit(true);
                    setTyped(String(payFirst));
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm font-medium transition-colors hover:bg-secondary"
                >
                  <CalendarClock className="size-4" />
                  {props.canDecide ? <Tx>Release on credit</Tx> : <Tx>Ask for credit</Tx>}
                </button>
              ) : props.canDecide ? (
                <CreditButton
                  cargoId={props.cargoId}
                  cargoReference={props.cargoReference}
                  customer={props.customerName}
                  invoiceNumber={bill.number}
                  amountLabel={bill.outstandingTzs !== null ? fmt(bill.outstandingTzs, "TZS") : fmt(bill.outstanding, "USD")}
                  onCredit={false}
                />
              ) : (
                <AskCreditButton
                  invoiceId={bill.id}
                  invoiceNumber={bill.number}
                  cargoReference={props.cargoReference}
                  customer={props.customerName}
                  owedLabel={bill.outstandingTzs !== null ? fmt(bill.outstandingTzs, "TZS") : fmt(bill.outstanding, "USD")}
                />
              );

  const quick = "inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors hover:bg-secondary";

  const dialogs = (
    <>
      {dialog === "discount" ? (
        <DiscountDialog invoiceId={bill.id} total={bill.total} rate={rate} onClose={() => setDialog(null)} onSaved={() => setTyped(null)} />
      ) : null}
      {dialog === "rate" ? (
        <RateDialog
          invoiceId={bill.id}
          standardRate={bill.standardRate}
          appliedRate={bill.appliedRate}
          cbm={bill.cbm}
          category={bill.category}
          categories={props.categories}
          onClose={() => setDialog(null)}
          onSaved={() => setTyped(null)}
        />
      ) : null}
      {dialog === "fx" ? (
        <ExchangeRateDialog invoiceId={bill.id} total={bill.total} current={rate} onClose={() => setDialog(null)} onSaved={() => setTyped(null)} />
      ) : null}
    </>
  );

  return (
    <div className="border-l-2 border-brand px-4 py-3.5">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 text-left font-medium">
        <Wallet className={props.settled ? "size-4 text-success" : "size-5 text-brand"} />
        <span className={props.settled ? "text-sm" : "whitespace-nowrap text-base"}>
          {props.settled ? <Tx>{"Settled in full"}</Tx> : <Tx>{"Record payment"}</Tx>}
        </span>
        {!props.settled ? (
          <span className="tnum ml-auto whitespace-nowrap text-right text-brand">
            <span className="block text-base font-bold leading-tight">{owedLead}</span>
            {owedUnder ? <span className="block text-xs text-muted-foreground">{owedUnder}</span> : null}
          </span>
        ) : null}
      </button>

      {open && props.settled ? (
        <div className="mt-3 space-y-2 border-t pt-3">
          <p className="text-xs text-muted-foreground">
            {tx("This bill is settled. These change the bill itself — use them to correct a price or a rate that was wrong.")}
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {corrections}
            {props.canChangeRate ? (
              <button type="button" onClick={() => setDialog("fx")} className="flex items-center gap-1.5 text-xs text-brand hover:underline">
                <ArrowLeftRight className="size-3.5" />
                {tx("Change the rate")}
              </button>
            ) : null}
          </div>
          {dialogs}
        </div>
      ) : null}

      {open && !props.settled ? (
        bill.pending ? (
          <div className="mt-3 space-y-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
            <p>
              {props.canDecide
                ? <Tx>{"Support recorded a payment on this bill that is waiting for you. Confirm it here if the money is in, or open the queue to send it back."}</Tx>
                : <Tx>{"A payment for this bill is already waiting for Finance."}</Tx>}{" "}
              <Link href="/app/finance/collections/verify" className="font-semibold underline underline-offset-2">
                {tx("Open Verify payments")}
              </Link>
            </p>
            {bill.pendingClearing ? (
              <p className="font-semibold">
                {props.canDecide
                  ? <><Tx values={[String(bill.pendingClearing)]}>{"Confirming it also clears {0} left short."}</Tx></>
                  : <><Tx values={[String(bill.pendingClearing)]}>{"Finance has been asked to clear {0} left short."}</Tx></>}
              </p>
            ) : null}
            {props.canDecide && bill.pendingPaymentId ? (
              <ConfirmWaiting paymentId={bill.pendingPaymentId} />
            ) : null}
          </div>
        ) : (
          <form action={action} className="mt-4 flex flex-col gap-3">
            <input type="hidden" name="customerId" value={props.customerId} />
            <input type="hidden" name="invoiceIds" value={bill.id} />
            <input type="hidden" name="currency" value={currency} />
            <input type="hidden" name="cargoAmount" value={cargo || ""} />
            <input type="hidden" name="idempotencyKey" value={key} />
            {releasing && halfIn ? <input type="hidden" name="releaseOnCredit" value="1" /> : null}

            {/* ON A PHONE, EVERYTHING THAT CAN BE DONE IS SEEN FIRST. The order
                classes below follow it: the amount, the credit it may turn
                into, the account, then the parts most payments leave alone. */}
            <div className="flex flex-wrap items-center gap-2 lg:hidden">
              {creditButton}
              {props.canChangeBill ? (
                <button type="button" onClick={() => setDialog("discount")} className={quick}>
                  <Tag className="size-3.5 text-brand" />
                  {tx("Discount")}
                </button>
              ) : null}
              {props.canChangeBill && bill.cbm ? (
                <button type="button" onClick={() => setDialog("rate")} className={quick}>
                  <Scale className="size-3.5 text-brand" />
                  {tx("Edit price")}
                </button>
              ) : null}
              {props.canChangeRate ? (
                <button type="button" onClick={() => setDialog("fx")} className={quick}>
                  <ArrowLeftRight className="size-3.5 text-brand" />
                  {tx("Change the rate")}
                </button>
              ) : null}
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 max-lg:order-1">
              <div className="space-y-1.5">
                <Label className="text-xs">{tx("Cargo charge")}</Label>
                <Input
                  inputMode="decimal"
                  required
                  value={shown}
                  onChange={(e) => setTyped(e.target.value === "" ? null : e.target.value)}
                  className="tnum h-10 font-mono text-base"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">{tx("Paid in")}</Label>
                <NativeSelect
                  value={currency}
                  onChange={(e) => {
                    setCurrency(e.target.value as "TZS" | "USD");
                    setTyped(null);
                    setTransport("");
                    setTransportFrom("");
                    setAccountId("");
                  }}
                  className="h-10 w-24"
                >
                  {bill.outstandingTzs !== null ? <option value="TZS">TZS</option> : null}
                  <option value="USD">USD</option>
                </NativeSelect>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 max-lg:order-4">
              <div className="space-y-1.5">
                <Label className="text-xs">{tx("Transport they added")}</Label>
                <Input
                  name="transport"
                  inputMode="decimal"
                  placeholder="0"
                  value={transport}
                  onChange={(e) => setTransport(e.target.value)}
                  className="tnum h-10 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">{tx("Transport settled from")}</Label>
                <NativeSelect
                  name="transportAccountId"
                  required={fare > 0}
                  disabled={!(fare > 0)}
                  value={transportFrom}
                  onChange={(e) => setTransportFrom(e.target.value)}
                  className="h-10 disabled:opacity-50"
                >
                  <option value="" disabled>
                    {tx("Cash or the Lipa number")}
                  </option>
                  {fareAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {<Tx>{a.name}</Tx>}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>

            <div className={cn("space-y-2.5 max-lg:order-5", !props.storageLine && "max-lg:hidden")}>
              <div className="space-y-2.5 empty:hidden max-lg:hidden">{corrections}</div>
              {props.storageLine ? (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Ban className="size-3.5" />
                  {<Tx>{props.storageLine}</Tx>}
                </p>
              ) : null}
            </div>

            {settles ? (
              <p className="tnum rounded-md border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground max-lg:order-1">{<Tx>{settles}</Tx>}</p>
            ) : null}

            {props.canChangeRate ? (
              <button type="button" onClick={() => setDialog("fx")} className="hidden items-center lg:flex gap-1.5 text-xs text-brand hover:underline">
                <ArrowLeftRight className="size-3.5" />
                {tx("Change the rate")}
              </button>
            ) : null}

            {onCredit ? (
              <div className="space-y-2 rounded-md border border-warning/40 bg-warning/[0.06] px-3 py-2.5 max-lg:order-2">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-warning">
                    {props.canDecide ? <Tx>Release on credit</Tx> : <Tx>Ask for credit</Tx>}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setOnCredit(false);
                      setTyped(null);
                    }}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="size-3.5" />
                    <Tx>Cancel credit</Tx>
                  </button>
                </div>
                <dl className="tnum space-y-1 text-sm">
                  {/* Two figures, each said once: what is handed over today —
                      the amount in the box above — and what is left for the
                      ten days. The minimum is named only when it is not met. */}
                  <div className="flex items-baseline justify-between gap-3">
                    <dt><Tx>Pay today</Tx></dt>
                    <dd className={cn("font-bold", halfIn ? "text-success" : "text-destructive")}>{fmt(cargo, currency)}</dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
                    <dt><Tx values={[String(CREDIT_TERMS.days)]}>{"Balance in {0} days"}</Tx></dt>
                    <dd className="font-semibold">{fmt(leftAfter, currency)}</dd>
                  </div>
                </dl>
                {!halfIn ? (
                  <p className="tnum text-xs font-medium text-destructive">
                    <Tx values={[fmt(Math.ceil(payFirst - cargo), currency)]}>{"Not half yet — add {0} more."}</Tx>
                  </p>
                ) : null}
                <CreditTermsNote />
              </div>
            ) : null}

            <div className="empty:hidden max-lg:order-2">
            {over ? (
              <p className="rounded-md border border-warning/40 bg-warning/[0.06] px-3 py-2 text-sm font-semibold">
                <Tx>Overpaid</Tx> {fmt(cargo - owed, currency)}
              </p>
            ) : onCredit ? null : cargo > 0 && cargo < owed ? (
              <ShortfallNotice
                gapTzs={
                  bill.outstandingTzs === null
                    ? 0
                    : currency === "USD" && rate
                      ? Math.max(0, bill.outstandingTzs - Math.round((Math.round(cargo * 100) * rate) / 100))
                      : Math.max(0, bill.outstandingTzs - cargo)
                }
                gapUsd={
                  currency === "USD"
                    ? Math.round((owed - cargo) * 100) / 100
                    : rate
                      ? Math.round(((owed - cargo) / rate) * 100) / 100
                      : null
                }
                canClear
                decides={props.canDecide}
                armed={clearArmed}
                onArmedChange={setClearArmed}
                billNumber={bill.number}
              />
            ) : null}
            </div>

            {eligible.length > 0 ? (
              <div className="space-y-1.5 max-lg:order-3">
                <Label className="text-xs">{tx("Landed in")}</Label>
                <NativeSelect name="accountId" required value={accountId} onChange={(e) => setAccountId(e.target.value)} className="h-10">
                  <option value="" disabled>
                    {tx("Choose the account")}
                  </option>
                  {eligible.map((a) => (
                    <option key={a.id} value={a.id}>
                      {<Tx>{a.name}</Tx>}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning max-lg:order-3">
                <Tx>No open account can hold</Tx> {currency}<Tx>. Switch the money above, or open an account for it first.</Tx>
              </p>
            )}

            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-warning/40 bg-warning/[0.06] px-3 py-2 text-xs max-lg:order-6">
              <Paperclip className="size-3.5 text-warning" />
              <span className="font-medium text-warning">{tx("Proof")}</span>
              <input
                type="file"
                name="proof"
                accept="image/*,application/pdf"
                className="min-w-0 flex-1 text-[11px] file:mr-2 file:rounded file:border-0 file:bg-warning/15 file:px-2 file:py-0.5 file:text-warning"
              />
            </label>

            {/* No date to type: the payment is dated the moment it is
                recorded, and every later change keeps its own time. */}
            <div className="empty:hidden max-lg:order-7">
              <FormMessage error={state.error} ok={state.ok} />
            </div>
            <div className="flex flex-wrap items-center gap-2 max-lg:order-8">
              <SubmitButton
                size="sm"
                pendingLabel={tx("Recording…")}
                disabled={cargo <= 0 || (releasing && !halfIn)}
                className={cn("max-lg:h-11 max-lg:w-full", releasing && "bg-warning text-white hover:bg-warning/90")}
              >
                {releasing ? (
                  props.canDecide ? <Tx>{"Record & release on credit"}</Tx> : <Tx>{"Submit & ask for credit"}</Tx>
                ) : props.canDecide ? <Tx>{"Confirm payment"}</Tx> : <Tx>{"Submit to Finance"}</Tx>}
              </SubmitButton>
              {/* On a phone it stands at the top of the form instead. */}
              <div className="contents max-lg:hidden">{creditButton}</div>
            </div>
            <p className="text-[11px] text-muted-foreground max-lg:order-9">
              {props.canDecide
                ? <Tx>{"It counts against the bill straight away, and the receipt is issued."}</Tx>
                : <Tx>{"Nothing is settled until Finance verifies it. No money moves on this screen."}</Tx>}
            </p>
            {dialogs}
          </form>
        )
      ) : null}
    </div>
  );
}

function BillPanel({
  bill,
  atDar,
  cargoId,
  raiseBill,
}: {
  bill: CargoBill | null;
  atDar: boolean;
  cargoId: string;
  raiseBill: boolean;
}) {
  const tx = useT();
  if (!bill && raiseBill) {
    return (
      <div className="px-4 py-3.5">
        <p className="flex items-center gap-2 text-sm font-medium">
          <FileText className="size-4 text-muted-foreground" />
          {tx("Waiting for price confirmation")}
        </p>
        <p className="mt-0.5 mb-2.5 text-xs text-muted-foreground">
          {tx("No container is on record for this consignment, so its bill is raised here from the rate book and confirmed on the invoice.")}
        </p>
        <GenerateInvoiceButton cargoId={cargoId} />
      </div>
    );
  }
  if (!bill) {
    return (
      <div className="px-4 py-3.5">
        <p className="flex items-center gap-2 text-sm font-medium">
          <FileText className="size-4 text-muted-foreground" />
          {atDar ? <Tx>{"Waiting for price confirmation"}</Tx> : <Tx>{"Priced once it lands"}</Tx>}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {atDar
            ? <Tx>{"Finance confirms the price on the arrived container, and the bill appears here."}</Tx>
            : <Tx>{"The bill is raised from the volume Dar counts off the container."}</Tx>}
        </p>
      </div>
    );
  }
  const confirmed = bill.status !== "DRAFT";
  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <FileText className="size-4 shrink-0 text-brand" />
          <span className="truncate">{tx("The bill (invoice)")}</span>
        </p>
        <DocLinks
          pdf={confirmed ? `/app/finance/invoices/${bill.id}/pdf` : null}
          open={`/app/finance/invoices/${bill.id}`}
          openLabel={tx("Open")}
        />
      </div>
      <p className="tnum mt-1 text-xs text-muted-foreground">{bill.number}</p>
    </div>
  );
}

/**
 * A document's two links, kept quiet beside its title: save the PDF straight
 * to the phone, or open the page (where it prints). They are the same size
 * and weight on the bill and the pickup note so neither row shouts over the
 * payment form above them.
 */
function DocLinks({ pdf, open, openLabel }: { pdf: string | null; open: string; openLabel: string }) {
  const tx = useT();
  const link =
    "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors hover:bg-secondary";
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {pdf ? (
        <a href={pdf} download className={link}>
          <Download className="size-3.5 text-brand" />
          {tx("Download")}
        </a>
      ) : null}
      <Link href={open} className={link}>
        {openLabel}
      </Link>
    </div>
  );
}

function PickupPanel(props: Props & { settled: boolean }) {
  const tx = useT();
  const [state, action] = useActionState<{ error?: string; ok?: string }, FormData>(issuePickupNote, {});
  const note = props.pickupNote;

  if (note && note.status !== "CANCELLED") {
    return (
      <div className="px-4 py-3">
        {/* The number sits on the line below: with it in the title the two
            links no longer fit beside it on a phone and drop underneath. */}
        <div className="flex items-center justify-between gap-3">
          <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <QrCode className="size-4 shrink-0 text-success" />
            <span className="truncate"><Tx>Pickup note</Tx></span>
          </p>
          <DocLinks
            pdf={`/app/finance/pickup-notes/${note.id}/pdf`}
            open={`/app/finance/pickup-notes/${note.id}`}
            openLabel={tx("Open")}
          />
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          <span className="tnum">{note.number}</span>
          {" · "}
          {note.status === "USED"
            ? <Tx>{"Used — cargo collected."}</Tx>
            : note.onCredit
              ? <Tx>{"Released on credit — the customer can collect; the bill is still owed."}</Tx>
              : <Tx>{"Active — the customer can collect."}</Tx>}
        </p>
      </div>
    );
  }

  if (!props.canDecide) {
    return (
      <div className="px-4 py-3.5">
        <p className="flex items-center gap-2 text-sm font-medium">
          <QrCode className="size-4 text-muted-foreground" />
          {tx("No pickup note yet")}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">{tx("Appears once the bill is settled.")}</p>
      </div>
    );
  }

  const blocked = !props.atDar || !props.bill || !props.settled;
  return (
    <div className="px-4 py-3.5">
      <form action={action} className="space-y-2">
        <input type="hidden" name="cargoId" value={props.cargoId} />
        <p className="flex items-center gap-2 text-sm font-medium">
          <QrCode className={cn("size-4", blocked ? "text-muted-foreground" : "text-brand")} />
          {tx("Issue pickup note")}
        </p>
        <p className="text-xs text-muted-foreground">
          {blocked
            ? <Tx>{"Needs the cargo at Dar and the bill settled."}</Tx>
            : <Tx>{"This clears the cargo for release and tells the warehouse."}</Tx>}
        </p>
        <FormMessage error={state.error} ok={state.ok} />
        <SubmitButton size="sm" className="px-2.5" disabled={blocked} pendingLabel={tx("Issuing…")}>
          {tx("Issue pickup note")}
        </SubmitButton>
      </form>
    </div>
  );
}

/** Finance confirming the claim Support left on this bill, without leaving the page. */
function ConfirmWaiting({ paymentId }: { paymentId: string }) {
  const tx = useT();
  const [state, action] = useActionState(verifyPayment, {});
  return (
    <form action={action} className="space-y-1.5">
      <input type="hidden" name="paymentId" value={paymentId} />
      <SubmitButton size="sm" pendingLabel={tx("Confirming…")}>
        {tx("Confirm this payment")}
      </SubmitButton>
      <FormMessage error={state.error} ok={state.ok} />
    </form>
  );
}
