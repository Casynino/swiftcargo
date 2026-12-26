# Swift Cargo

Sea freight ERP: Guangzhou → Dar es Salaam. Loose cargo (LCL) and full
containers (FCL), ~28–30 days at sea. **This will be a live business.** Real
staff will record real money in it, so a wrong figure on a screen is a wrong
figure in somebody's books.

- Reference architecture: `../TargetExpress` (air cargo, same stack). Reference
  for *technique* only — see `docs/ARCHITECTURE.md` §4 for what must not cross.
- Prior system: `../SwiftCargoTz` (Laravel + Flutter, live). Source of business
  truth and, eventually, of data.

## Stack

Next.js 15 App Router · React 19 (RSC + server actions) · Prisma 6 · Postgres ·
Tailwind · NextAuth v5.

## Rules that are not negotiable

**Every `"use server"` export calls `authorize(...)` itself.** A server action is
a public endpoint whether or not a button renders for it. A control that is
merely unrendered is not a permission.

**Money is derived, never stored.** Outstanding = `total − Σ(VERIFIED payments)`,
computed at read time. There is no balance column and there must never be one.

**Two measurements, both kept.** China and Dar each record their own weight,
count and CBM on their own receiving row. Neither row overwrites the other; the
screen shows both and the difference. That difference is the only evidence of
what happened at sea.

**The record belongs to the floor holding the cargo, and the bill follows it.**
Guangzhou corrects a consignment until Dar books it in; Dar corrects it from
then on, and — by the owner's decision — may also correct one not yet booked
in. Dar edits the package lines just as Guangzhou does: type, count, sides,
weight, volume. Every field that moves goes to `FieldChange` with the old value
first. After Dar check-in China's receiving totals are left as China measured
them and Dar's volume follows its corrected lines; a line is never removed and
its count never lowered — a carton that came off the container and is gone is a
case. After release Dar's count may still rise, never fall. A bill is priced
from the lines as they stand (Dar's totals first for untyped cargo), and every
correction — line, Dar's count, a second check-in — re-prices a DRAFT from the
rate book. An issued bill is never moved by a measurement; that is Finance's,
by discount or re-price with a reason.

**CBM is a figure the warehouse owns, and every version of it is kept.**
`lib/cbm.ts` is the only place that multiplies three sides by a quantity. The
receiving counter also accepts a volume typed straight in, because the paper
book has one volume column and a pallet of engine parts has no three sides — a
volume the dimensions do not account for is stored with `cbmOverridden`, which
never comes off the line. Any later change writes old value, new value, actor
and reason to `FieldChange` before it takes effect. Correcting a line stops when
the cargo stops being amendable by that desk; after that it takes
`cbm.override`.

**The rate book prices cargo types, per line.** `ShippingRate` rows are named by
the company's own categories, and each measured line is charged at the rate for
its own type — two hundred cartons of shoes and a machine on one note are not
the same money per cubic metre. By the owner's decision, copied from the air
side, a type with no live rate of its own is charged at the general rate
(`cargoType` null) for the service; the price list shows the rate each row took.
Only a book with neither leaves a line unpriced, and that row is named and left
waiting while the rest are confirmed.

**A new book rate reaches the open bills.** By the owner's decision (14
December 2026) changing a rate also re-prices unpaid bills, issued ones
included, while the cargo is not collected — after showing how many. A bill
with a payment (verified or waiting), a special rate or a typed freight stays
(`lib/rate-apply.ts`).

**Prices are confirmed a list at a time.** Dar check-in raises a DRAFT from the
rate book (`lib/price-confirmation.ts`), outside the check-in and never able to
fail it. The price list — each waiting container, and the cargo in Dar with no
container — shows every figure; the confirmer changes a row's cargo type or rate
on the row (FieldChange, old value first), and one press, "Confirm all N prices",
prices anything still without a draft and issues each bill in its own
transaction: exchange-rate row pinned, accounts snapshotted, customer told. An
agreed rate survives confirming; a row the book cannot price blocks only itself.
`invoice.priceConfirm` is Support's, Finance's, the Manager's and the owner's.

**The system does the arithmetic; the warehouse does the counting.** Receiving
asks for what is physically there — customer, category, packages, pieces,
weight, volume, receipt number, photos — and everything derivable follows from
it: the reference, the CBM, the valuation snapshot, the delivery note, the
inventory row, the timeline, the customer notification, the packing list, the
container totals. A screen that asks a clerk for a figure the system already
holds is a bug.

**Cargo waits in China until somebody loads it.** Receiving never asks which
container. Loading is picking existing consignments off the floor list — never
re-entering customer, mark, packages, pieces, weight, volume or category.

**The packing list is derived, not typed.** It is the container's contents read
back out, live while the box is open, frozen automatically when it is sealed.

**A sealed or sailing box can be taken back until Dar books it in.** Guangzhou
(`container.load`) presses "Cancel sending, take it back" with a reason: the
container returns to loading, every consignment stays on it as assigned, and the
ordinary loading list adds forgotten goods or takes goods back to the Guangzhou
floor. The departure date and arrival estimate it carried go to `FieldChange`
before they are cleared, the container's and each consignment's history record
the step, customers told it had sailed are told it has not, and sealing again
draws the packing list again as a new version under the same number. Once the
box has arrived it is Dar's, and `takeContainerBack` refuses.

**Dar reviews before it accepts.** Expected against actual, per consignment. A
consignment that did not come off the container becomes `MISSING_AT_DAR` with a
case — never a receiving record with zero packages — and the rest of the
container carries on being booked in.

**The warehouse never sees a price, except the rate book.** `CHINA_WAREHOUSE`
has no `finance.view`, and the receiving screens carry no money at all. By the
owner's decision (14 December 2026) Guangzhou may read the rate book
(`rate.view`), never a consignment's value, a bill or a payment. Finance, the
Manager and the owner change rates; Support and Guangzhou read them. A rate the
owner changes moves the open bills too, though the owner edits no single bill. The floor is asked to measure
honestly, which is easier when measuring has no visible price attached.

**Priced in USD, collected in TZS.** An invoice pins the `ExchangeRate` row it
used when it is issued. Never re-read today's rate against an older bill.
Balances are kept in whole shillings: each payment stores `baseCurrencyAmount`
at its own rate and `lib/invoice-balance.ts` compares that with the bill in
shillings. `lib/currency.ts` is the only place money changes currency (Decimal,
rounded once: USD to the cent, TZS to the shilling). Never add a USD column to a
TZS column. `npm test` covers the arithmetic.

**More than the bill owes is taken, not refused.** By the owner's decision (25
December 2026), as on the air side, a payment above what is owed is recorded
whole — no tick, no reason asked. The payment carries "X more than was owed" in
`overpaymentReason`, and every screen and bill says "Overpaid", never "credit".
Nothing is held for the customer and nothing is carried to another bill.

**An invoice keeps the accounts it was issued with.** Issuing writes the live
collection accounts to `Invoice.paymentSnapshot`, and the invoice page and PDF
print that copy (`lib/invoice-accounts.ts`). Only drafts and bills issued before
the copy existed print today's accounts. Editing an account never redraws a bill
a customer is holding.

**NMB is held back for now.** By the owner's decision (10 December 2026) the
two NMB accounts are printed on no bill, issued ones included; customers are
given CRDB. The list is in `lib/invoice-accounts.ts`; empty it to bring NMB
back. The same file keeps Target Express's two lipa numbers off every Swift
bill for good.

**VAT is on `CompanySetting`, not in code.** A tax rate changes by law, not by
deploy.

**The owner watches and administers; the manager supervises; the desks do the
work.** ADMIN (the Director, MD) and MANAGER (the Director) hold every `*.view`
permission and none of `DAILY_WORK` in `lib/rbac.ts` — receiving, scanning,
loading and sending containers, releasing cargo, recording and verifying
payments, billing, preparing payroll, answering customers. Those belong to China,
Dar, Finance and Support, unchanged. The manager alone keeps the management-level
corrections and decisions (confirming prices and discounts, correcting a
consignment or CBM, closing or undoing a container's count, deleting cargo or a
customer, assigning and closing cases); ADMIN keeps staff, settings, warehouses,
website, exchange rate, audit and the expense and payroll sign-off. A page that
only *shows* progress must be gated on a view permission, never on a desk's
action. To do a desk's job, work as the person who holds it. One exception, by
the owner's decision (21 December 2026): the manager takes payments in as
Support does — `payment.submit`, one bill or several merged — and they wait for
Finance. Verifying stays Finance's alone.

**The customer gate is `customerId` from the session.** Never an id from a URL,
a form field or a request body. Changing a number in an address bar is the whole
attack, and the only defence that works is never reading the number.

**A customer on the books opens their own login: phone, then email and a
password.** By the owner's decision there is no code for activation — a number
on our books is enough — and the login attaches to the existing Customer, never
a second record. The price is that anyone who knows a number can open that
customer's login first, so Support is notified every time one is opened and the
customer page shows the email that took it. A forgotten password is different:
a phone number alone must never be able to take one back, so a reset needs the
six-digit one-time code Support, the manager or the owner (`customer.activate`)
gives (`lib/customer-activation.ts`: 15 minutes, once, five guesses, only a
hash kept). An unknown number registers as new. There is no SMS or email
provider yet; when one is added it replaces the person reading the code out.

**Goods go on credit on one set of terms, and nobody picks them.** By the
owner's decision (26 December 2026) a release before the bill is settled needs
at least half of it verified as paid — counted across every bill handed in
together, so on a merged payment it is half of the ticked total — and the rest
is due ten days after the release. A shortfall the desk cleared is not money
and never counts toward the half. From the eleventh day a tenth of what is
still unpaid goes onto the bill as its own "Late charge" line, and another
every seventh day, each worked out on a figure that already holds the last
(`lib/credit-terms.ts`, `lib/late-charge.ts`, run with the nightly storage
job). The percent is pinned on the pickup note (`creditLatePercent`); a note
without one was released before the rule and is never charged. Finance releases
— from the bill, or with a tick beside a part payment; Support and the manager
send the same tick or the Ask button up to Finance. The Credit page sends the
customer the reminder on WhatsApp, with the balance, the due day and the terms.

**Release is computed, not asserted.** No permission grants "this may go" —
`release.execute` is only the authority to act on the answer. A warehouse never
releases on a screenshot, a phone call or a customer's word.

**Document numbers come from `Counter`, inside the caller's transaction.**
Never from the bare prisma singleton.

**Sender ≠ receiver.** Cargo has both. The receiver is invoiced and may collect.
Releasing to the sender is releasing to the wrong person.

**Every state change is appended** — `CargoStatusHistory`, `ContainerEvent`,
`ExceptionEvent`, `FieldChange`, `AuditLog`. None of those is ever updated or
deleted.

**A renamed customer is renamed everywhere.** By the owner's decision (14
December 2026) a new name also changes the shipping mark (unless the mark was
typed as something else), the mark on their cargo, their delivery notes (a new
version) and their login — `lib/customer-rename.ts`, old values in
`FieldChange`. Frozen packing lists are left as they were.

## Language

Every user-facing string goes through `t(locale, "English")`. English is the key
and `lib/i18n.ts` is the one dictionary. Staff screens read in English or
Chinese (`User.locale`, read each request); the customer side is English and
Swahili. On a staff screen: `T()` in a server page, `useT()` in a client
component, `<Tx>` anywhere — it also takes a label read out of a table. A
sentence with a name or a figure in it is translated whole and then filled —
`fill(T("Edit {0}"), name)` or `<Tx values={[name]}>{"Edit {0}"}</Tx>` — never
glued from pieces, because Chinese puts the name somewhere else. An English word
that is two in Chinese takes a tag the reader never sees: `"Rate##exchange"`.
Customer documents (delivery note, packing list, invoice, receipt, pickup note,
statement, labels) stay English and Swahili.

## Comments

Comments explain constraints the code cannot show — why a guard exists, what
broke without it. Match the surrounding voice. Never write "fixed", "audit", or
reference a task.

## The credit

The sign-in and register pages carry one quiet line, "Sea Freight System by
Nino". It opens https://www.casynino.com in a new tab; the address lives in
`lib/portfolio.mjs`. The old portfolio page at `/nino` is gone, and
`next.config.mjs` redirects `/nino` and everything under it there permanently.

## Verifying

`npm test` runs the test files one at a time: they share the local database, and
run side by side one borrows a user another is about to delete.

Local Postgres (`swiftcargo`), dev server on `npx next dev -p 3177`. Drive the
real forms in a browser rather than trusting that it compiles. Seeded staff are
`<desk>@swiftcargo.co.tz` with `SEED_ADMIN_PASSWORD` from `.env`:
`admin`, `manager`, `support`, `china`, `dar`, `finance`.
