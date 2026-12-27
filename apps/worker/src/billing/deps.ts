import type { FileStore } from '@cq/adapters';
import { formatMoney } from '@cq/billing';
import { raiseAlert, type AlertInput, type Applied, type Db, type TakenPayment } from '@cq/db/pipeline';
import type { Charge, PaymentFailure, PaymentProvider } from '@cq/payments';
import type { PrintReport } from '../audit/pdf';
import type { Mailer } from '../reports/mailer';

/** What the work on billing uses (step 15); tests pass fakes. */
export interface BillingDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  /** Razorpay with our keys; null on a deployment without them, where nobody can pay. */
  readonly provider: PaymentProvider | null;
  /** The web app's address: where a browser goes back to from the payment page. */
  readonly appUrl: string;
  /** Our own storage, which keeps the invoices' PDFs. */
  readonly files: FileStore;
  /** The PDF service; null without one, and then invoices wait for their PDF. */
  readonly print: PrintReport | null;
  /** The mail service; null without one, and then no email about a plan is sent and no data deleted for one. */
  readonly mail: Mailer | null;
  /**
   * Gives up the Slack token in a box of a workspace that is gone, so nobody can use it any more, and says
   * whether Slack did. Null without the key to the boxes.
   */
  readonly giveUpSlack: ((tokenBox: string, workspaceId: string) => Promise<boolean>) | null;
  readonly product: { readonly name: string };
  /** Tells us, the founders, once (SP-31): never of a customer by name. */
  readonly notify: (alert: AlertInput & { readonly subject: string; readonly id: string }) => void;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn'>;
}

/** The founders hear of each subject once, until one of them settles it on /admin. */
export async function tellFounders(
  { db, notify, now, log }: Pick<BillingDeps, 'db' | 'notify' | 'now' | 'log'>,
  subject: string,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const alert = { kind: 'billing', subject, message, details } as const;
  const { id, isNew } = await raiseAlert(db, alert, now());
  if (!isNew) return;
  log.warn(`billing: ${message}`);
  notify({ ...alert, id });
}

/** The provider did not do what we asked, and will not without one of us. */
export const tellOfFailure = (deps: BillingDeps, asked: string, failure: PaymentFailure): Promise<void> =>
  tellFounders(
    deps,
    failure.kind === 'login' ? 'login' : asked,
    failure.kind === 'login'
      ? `Razorpay does not accept our keys, so nobody can pay: ${failure.error}`
      : `Razorpay did not ${asked}: ${failure.error}`,
  );

/** The founders hear of money that paid for nothing, and of a founding price beyond the 25 places. */
export async function tellOfPayment(
  deps: BillingDeps,
  { outcome, beyondFounding }: Applied,
  payment: TakenPayment | null,
): Promise<void> {
  if (!payment) return;
  const { paymentId, amountMinor, currency } = payment;
  if (outcome === 'stray')
    await tellFounders(
      deps,
      paymentId,
      `${formatMoney(amountMinor, currency)} was paid for nothing, so it has to go back: payment ${paymentId}`,
      { payment_id: paymentId, amount_minor: amountMinor, currency },
    );
  if (beyondFounding)
    await tellFounders(
      deps,
      `founding ${paymentId}`,
      `All founding places had gone when payment ${paymentId} arrived; its price is kept as promised`,
      { payment_id: paymentId },
    );
}

/**
 * A charge with how it was paid and what the provider keeps of it. When only that cannot be read, the
 * customer still gets what they paid for: the fee is filled in at night.
 */
export async function takenPayment(provider: PaymentProvider, charge: Charge): Promise<TakenPayment> {
  const read = await provider.readPayment(charge.paymentId);
  return {
    ...charge,
    method: read.ok ? read.value.method : 'Razorpay',
    fee: read.ok ? read.value.fee : null,
  };
}
