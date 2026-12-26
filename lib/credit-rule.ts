/**
 * THE FIGURES OF A RELEASE ON CREDIT, AND NOTHING ELSE.
 *
 * Kept apart from lib/credit-terms.ts so a screen can quote the rule without
 * pulling the database client into the browser. The arithmetic that uses these
 * lives there.
 */
export const CREDIT_TERMS = {
  /** Of the whole bill, verified as paid, before the goods may go. */
  minPaidPercent: 50,
  /** Days from the release until the rest is due. */
  days: 10,
  /** Of what is still unpaid, added once the due day has passed… */
  latePercent: 10,
  /** …and again every this many days after. */
  lateEveryDays: 7,
} as const;
