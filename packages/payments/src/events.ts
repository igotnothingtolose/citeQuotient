import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * What Razorpay's webhooks say (step 15 section 4.2). A message is only a nudge: it names what changed, and
 * the worker reads the present state from Razorpay. So one that comes twice, late or out of order does no
 * harm, and nothing about the customer or the money is kept from it.
 */

export interface PaymentEvent {
  /** Razorpay's id of the message, the same each time it is sent again. */
  readonly id: string;
  /** Razorpay's name for what happened, such as `subscription.charged`. */
  readonly type: string;
  readonly at: string;
  readonly mandateId: string | null;
  readonly linkId: string | null;
  readonly paymentId: string | null;
  readonly refundId: string | null;
}

/** Whether Razorpay signed this body with our webhook's secret. */
export function isFromRazorpay(secret: string, signature: string | undefined, body: string): boolean {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(Buffer.from(signature, 'hex'), expected);
}

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};

const EVENT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TYPE = /^[a-z_]{1,40}\.[a-z_]{1,40}$/;
/** The kinds of things whose changes we follow: the first word of the message's type. */
const FOLLOWED = /^(?:subscription|payment|payment_link|refund)\./;

/** An id as Razorpay writes them, `sub_Kf1a…`: nothing else gets into a queue or a query. */
function idOf(entity: unknown, prefix: string): string | null {
  const { id } = fields(fields(entity).entity);
  return typeof id === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9]{6,40}$`).test(id) ? id : null;
}

/**
 * What a message is about. `ignored` for a kind we do not follow, or one that names nothing; null for one
 * that cannot be read.
 */
export function readPaymentEvent(
  id: string | undefined,
  body: string,
  receivedAt: Date,
): PaymentEvent | 'ignored' | null {
  let message: Fields;
  try {
    message = fields(JSON.parse(body));
  } catch {
    return null;
  }
  const { event: type, created_at: time } = message;
  if (!id || !EVENT_ID.test(id) || typeof type !== 'string' || !TYPE.test(type)) return null;
  if (!FOLLOWED.test(type)) return 'ignored';
  const payload = fields(message.payload);
  const about = {
    mandateId: idOf(payload.subscription, 'sub'),
    linkId: idOf(payload.payment_link, 'plink'),
    paymentId: idOf(payload.payment, 'pay'),
    refundId: idOf(payload.refund, 'rfnd'),
  };
  if (Object.values(about).every((each) => each === null)) return 'ignored';
  const at = typeof time === 'number' && time > 0 && time < 1e11 ? new Date(time * 1000) : receivedAt;
  return { id, type, at: at.toISOString(), ...about };
}
