import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Prisma } from "@prisma/client";

import {
  CREDIT_TERMS,
  creditDueFrom,
  lateChargeOn,
  lateChargesDue,
  nextLateChargeAt,
  paidShare,
} from "@/lib/credit-terms";

const DAY = 86_400_000;
const D = (n: string | number) => new Prisma.Decimal(n);

/** A bill in dollars at 2,700, with the verified shillings paid against it. */
const bill = (usd: string, paidTzs: string[] = [], status = "VERIFIED") => ({
  total: D(usd),
  currency: "USD",
  fxRate: D(2700),
  totalTzs: D(usd).mul(2700),
  payments: paidTzs.map((amount) => ({
    status,
    amount: D(amount),
    currency: "TZS",
    fxRate: D(2700),
    baseCurrencyAmount: D(amount),
  })),
});

describe("the terms of a release on credit", () => {
  test("half first, ten days, then a tenth every week", () => {
    assert.deepEqual(
      { ...CREDIT_TERMS },
      { minPaidPercent: 50, days: 10, latePercent: 10, lateEveryDays: 7 }
    );
  });

  test("the rest falls due ten days after the goods go", () => {
    const released = new Date("2026-12-26T09:00:00+03:00");
    assert.equal(creditDueFrom(released).toISOString(), new Date("2027-01-05T09:00:00+03:00").toISOString());
  });
});

describe("how many late charges a bill should carry", () => {
  const due = new Date("2027-01-05T09:00:00+03:00");
  const at = (days: number, clock = "09:00:00") =>
    new Date(new Date(`2027-01-05T${clock}+03:00`).getTime() + days * DAY);

  test("none before the due day, and none on it — even late in the evening", () => {
    assert.equal(lateChargesDue(due, at(-3)), 0);
    assert.equal(lateChargesDue(due, at(0)), 0);
    assert.equal(lateChargesDue(due, at(0, "23:59:00")), 0);
  });

  test("the first from the day after, by Dar's calendar and not the hour", () => {
    assert.equal(lateChargesDue(due, at(1, "00:05:00")), 1, "just after Dar midnight");
    assert.equal(lateChargesDue(due, at(1)), 1);
    assert.equal(lateChargesDue(due, at(7)), 1, "still the first week");
  });

  test("another each seventh day after that", () => {
    assert.equal(lateChargesDue(due, at(8)), 2);
    assert.equal(lateChargesDue(due, at(14)), 2);
    assert.equal(lateChargesDue(due, at(15)), 3);
    assert.equal(lateChargesDue(due, at(22)), 4);
  });

  test("the next one is named a week on from the last", () => {
    assert.equal(nextLateChargeAt(due, at(1)).toISOString(), at(8).toISOString());
    assert.equal(nextLateChargeAt(due, at(9)).toISOString(), at(15).toISOString());
  });
});

describe("one week's charge", () => {
  test("a tenth of what is unpaid, to the cent", () => {
    assert.equal(lateChargeOn(D("500")).toString(), "50");
    assert.equal(lateChargeOn(D("6.75")).toString(), "0.68");
  });

  test("grows on itself: the second week is charged on the first", () => {
    const first = lateChargeOn(D("500"));
    const second = lateChargeOn(D("500").add(first));
    assert.equal(second.toString(), "55");
    assert.equal(lateChargeOn(D("500").add(first).add(second)).toString(), "60.5");
  });

  test("takes the percent pinned on the note, not today's", () => {
    assert.equal(lateChargeOn(D("500"), D("5")).toString(), "25");
  });
});

describe("has half been paid", () => {
  test("nothing paid is not half", () => {
    const share = paidShare([bill("100")]);
    assert.equal(share.enough, false);
    assert.equal(share.needed.toString(), "135000");
    assert.equal(share.shortBy.toString(), "135000");
    assert.equal(share.currency, "TZS");
  });

  test("a shilling short is short, and exactly half is enough", () => {
    assert.equal(paidShare([bill("100", ["134999"])]).enough, false);
    assert.equal(paidShare([bill("100", ["134999"])]).shortBy.toString(), "1");
    assert.equal(paidShare([bill("100", ["135000"])]).enough, true);
  });

  test("money waiting for Finance does not count", () => {
    assert.equal(paidShare([bill("100", ["200000"], "PENDING")]).enough, false);
  });

  test("a cleared shortfall is not money: it never counts toward the half", () => {
    /* 27,000 in cash and 243,000 written off on a 270,000 bill: settled, but
       only a tenth was handed over. */
    const cleared = bill("100", ["27000", "243000"]);
    cleared.payments[1] = { ...cleared.payments[1], writtenOff: true } as (typeof cleared.payments)[number];
    const share = paidShare([cleared]);
    assert.equal(share.paid.toString(), "27000");
    assert.equal(share.enough, false);
    assert.equal(share.shortBy.toString(), "108000");
    /* The same write-off beside a real half changes nothing. */
    const half = bill("100", ["135000", "10"]);
    half.payments[1] = { ...half.payments[1], writtenOff: true } as (typeof half.payments)[number];
    assert.equal(paidShare([half]).enough, true);
    assert.equal(paidShare([half]).paid.toString(), "135000");
  });

  test("counted across the bills together, whichever one the money landed on", () => {
    /* Two bills of 270,000 each; one settled whole, nothing on the other. */
    const share = paidShare([bill("100", ["270000"]), bill("100")]);
    assert.equal(share.total.toString(), "540000");
    assert.equal(share.paid.toString(), "270000");
    assert.equal(share.enough, true);
  });

  test("an overpaid bill counts only up to its own total", () => {
    /* 300,000 landed on a 270,000 bill: 270,000 counts, and half of 810,000 is 405,000. */
    const share = paidShare([bill("100", ["300000"]), bill("200")]);
    assert.equal(share.paid.toString(), "270000");
    assert.equal(share.enough, false);
  });

  test("no bills at all is never enough", () => {
    assert.equal(paidShare([]).enough, false);
  });
});
