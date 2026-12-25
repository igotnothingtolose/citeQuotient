import { GST_PERCENT } from './tax';
import { shareOf } from './money';

/**
 * What the payment providers keep, for the founders' figures (step 15 section 4.9, F8-16). Razorpay charges
 * on everything it collects, tax included, and adds GST to its fee, which we can claim back. What it
 * really kept is on each payment once it is made; this is the estimate until then.
 */

/** Percent of the amount collected: 2% in India and 3% abroad, and 0.99% more through Subscriptions. */
export const RAZORPAY_PERCENT = { domestic: 2, international: 3, subscriptions: 0.99 } as const;

export interface Fee {
  readonly feeMinor: number;
  /** GST on the fee. */
  readonly gstMinor: number;
}

export function razorpayFee(
  totalMinor: number,
  { international = false, subscription = true }: { international?: boolean; subscription?: boolean } = {},
): Fee {
  const percent =
    (international ? RAZORPAY_PERCENT.international : RAZORPAY_PERCENT.domestic) +
    (subscription ? RAZORPAY_PERCENT.subscriptions : 0);
  const feeMinor = shareOf(totalMinor, percent, 100);
  return { feeMinor, gstMinor: shareOf(feeMinor, GST_PERCENT, 100) };
}

/** Paddle as merchant of record: 5% and 50 cents a sale. We do not use it (FD-09); kept to compare with. */
export const paddleFee = (totalMinor: number): number => shareOf(totalMinor, 5, 100) + 50;

/** A fee as a share of the sale, in percent to one decimal: 5.4 for $6.45 of $119. */
export const feePercent = (feeMinor: number, totalMinor: number): number =>
  Math.round((feeMinor / totalMinor) * 1000) / 10;
