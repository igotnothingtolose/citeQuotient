import { asUser, createUser, DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { MINUTE_MS, start } from './billing-support';

/*
 * Money that goes back (step 15 section 4.10; F8-17), from a founder's decision to the credit note's PDF. In
 * a financial year far ahead, where no other test counts its documents.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const CLOCK = new Date('2073-11-21T06:00:00Z');
const STARTER = 1_179_882;

/** An agency on Agency Starter with its invoice, and a founder who gives money back. */
async function customer(tx: Tx) {
  const story = await start(tx, { clock: CLOCK });
  await story.subscribed();
  await story.papers();
  const [{ id: paymentId } = { id: '' }] = await story.payments();
  const founder = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
  const refund = (amount = STARTER, endPlan = false) =>
    asUser(
      tx,
      founder,
      (as) => as`
        select public.admin_refund_payment(p.id, ${amount}, 'Agreed with the customer', ${endPlan})
        from public.admin_payments() p where p.workspace_id = ${story.workspaceId}`,
    );
  const refunds = async () => [
    ...(await tx`
      select r.state, r.amount_minor::float8 as amount, r.error, p.refunded_minor::float8 as back,
             n.number as note, n.id as note_id, n.printed_at is not null as printed
      from public.refunds r
      join public.payments p on p.id = r.payment_id
      left join public.credit_notes n on n.refund_id = r.id
      where r.workspace_id = ${story.workspaceId} order by r.sent_at, r.id`),
  ];
  const asked = () => story.provider.calls.filter(({ name }) => name === 'refund');
  return { ...story, paymentId, founder, refund, refunds, asked };
}

describe('a refund that a founder decided on', () => {
  it('goes back at Razorpay, ends the plan with its mandate, and has a credit note', async () => {
    await inTest(async (tx) => {
      const { paymentId, provider, refund, refunds, look, papers, plan, files, told, log, hear } =
        await customer(tx);
      await refund(STARTER, true);
      expect(await look()).toMatchObject({ refunded: 1, stopped: 1 });
      expect(await look()).toMatchObject({ refunded: 0, stopped: 0 });
      expect(await plan()).toMatchObject({ status: 'cancelled', mandate: null });
      expect((await log()).at(-1)).toBe('ended (by itself)');
      const paid = await provider.readPayment(paymentId);
      expect(paid).toMatchObject({ value: { state: 'refunded', refundedMinor: STARTER } });

      expect(await papers()).toEqual({ issued: 1, printed: 1 });
      const [row] = await refunds();
      expect(row).toMatchObject({ state: 'sent', back: STARTER, note: 'CN/2073-74/0001', printed: true });
      expect(files.get(`credit-notes/${String(row!.note_id)}.pdf`)?.contentType).toBe('application/pdf');

      // The bank has it a day later, and Razorpay says so.
      const listed = await provider.listRefunds(paymentId);
      const refundId = listed.ok ? listed.value[0]!.id : '';
      provider.settle(refundId);
      expect(await hear({ type: 'refund.processed', refundId, paymentId })).toEqual({ outcome: 'followed' });
      expect(await refunds()).toMatchObject([{ state: 'done', back: STARTER, note: 'CN/2073-74/0001' }]);
      expect(told).toEqual([]);
    });
  });

  it('leaves the plan as it is when only a part goes back, or nobody said that it ends', async () => {
    await inTest(async (tx) => {
      const { refund, refunds, look, plan } = await customer(tx);
      const before = await plan();
      await refund(500_000);
      expect(await look()).toMatchObject({ refunded: 1, stopped: 0 });
      await refund(STARTER - 500_000);
      expect(await look()).toMatchObject({ refunded: 1, stopped: 0 });
      expect(await refunds()).toMatchObject([{ back: STARTER }, { back: STARTER }]);
      expect(await plan()).toEqual(before);
    });
  });

  it('is told to us when Razorpay refuses it, and nothing changes', async () => {
    await inTest(async (tx) => {
      const { paymentId, provider, refund, refunds, look, papers, plan, told, asked } = await customer(tx);
      await refund(STARTER, true);
      const error = 'Your account does not have enough balance to carry out the refund operation.';
      provider.failure = { ok: false, kind: 'refused', error };
      expect(await look()).toMatchObject({ refunded: 0 });
      provider.failure = null;
      expect(await look()).toMatchObject({ refunded: 0 });
      expect(await papers()).toEqual({ issued: 0, printed: 0 });
      expect(await refunds()).toMatchObject([{ state: 'refused', error, back: 0, note: null }]);
      expect(await plan()).toMatchObject({ status: 'active' });
      expect(told.map(({ message }) => message)).toEqual([
        `Razorpay did not give back ₹11,798.82 of payment ${paymentId}: ${error}`,
      ]);

      // With money in the account, a founder asks again.
      await refund(STARTER, true);
      expect(await look()).toMatchObject({ refunded: 1 });
      expect(asked()).toHaveLength(2);
      expect(await plan()).toMatchObject({ status: 'cancelled' });
    });
  });

  it('is asked for again under the same reference while Razorpay is away, and made once', async () => {
    await inTest(async (tx) => {
      const { provider, refund, refunds, look, at, told, asked } = await customer(tx);
      await refund();
      const minutes = (count: number) => at(new Date(CLOCK.getTime() + (10 + count) * MINUTE_MS));
      minutes(0);
      provider.failure = { ok: false, kind: 'later', error: 'Razorpay was not reached' };
      expect(await look()).toMatchObject({ refunded: 0 });
      expect(await refunds()).toMatchObject([{ state: 'requested', error: 'Razorpay was not reached' }]);
      provider.failure = null;
      expect(await look()).toMatchObject({ refunded: 0 });
      minutes(1);
      expect(await look()).toMatchObject({ refunded: 1 });
      expect(await refunds()).toMatchObject([{ state: 'sent', error: null, back: STARTER }]);
      const references = asked().map(({ about }) => (about as { reference: string }).reference);
      expect(references).toHaveLength(2);
      expect(new Set(references).size).toBe(1);
      expect(told).toEqual([]);
    });
  });

  it('waits when Razorpay does not take our keys, and we hear of that', async () => {
    await inTest(async (tx) => {
      const { provider, refund, refunds, look, told } = await customer(tx);
      await refund();
      provider.failure = { ok: false, kind: 'login', error: 'The api key provided is invalid' };
      expect(await look()).toMatchObject({ refunded: 0 });
      expect(await refunds()).toMatchObject([{ state: 'requested' }]);
      expect(told.map(({ subject }) => subject)).toEqual(['login']);
    });
  });
});

describe('a refund that somebody made on Razorpay’s own site', () => {
  it('is taken into our books as soon as Razorpay tells of it', async () => {
    await inTest(async (tx) => {
      const { paymentId, provider, refunds, papers, hear, told, plan } = await customer(tx);
      const refundId = provider.refundThere(paymentId, 500_000);
      expect(await hear({ type: 'refund.created', refundId, paymentId })).toEqual({ outcome: 'followed' });
      expect(await papers()).toEqual({ issued: 1, printed: 1 });
      expect(await refunds()).toMatchObject([
        { state: 'sent', amount: 500_000, back: 500_000, note: 'CN/2073-74/0001' },
      ]);
      expect(await plan()).toMatchObject({ status: 'active' });
      expect(told).toEqual([]);
    });
  });

  it('is taken in at night when no message came, whenever its payment was made', async () => {
    await inTest(async (tx) => {
      const { paymentId, provider, refunds, until, reconcile, told } = await customer(tx);
      await until('2073-12-10');
      const refundId = provider.refundThere(paymentId, STARTER);
      await until('2073-12-11');
      expect(await reconcile()).toMatchObject({ differences: 0 });
      expect(await refunds()).toMatchObject([{ state: 'sent', back: STARTER }]);

      // Days later it has not reached the customer after all: that is ours to settle.
      await until('2073-12-20');
      provider.settle(refundId, 'failed');
      await reconcile();
      await reconcile();
      expect(await refunds()).toMatchObject([{ state: 'returned', back: STARTER }]);
      expect(told).toEqual([
        {
          subject: `refund ${refundId}`,
          message: `A refund of payment ${paymentId} did not reach its customer, who is still owed the money: refund ${refundId}`,
        },
      ]);
    });
  });

  it('is nothing of ours when it is the token for approving a mandate', async () => {
    await inTest(async (tx) => {
      const { provider, hear } = await customer(tx);
      const token = { refundId: 'rfnd_Token000001', paymentId: 'pay_Token000001' };
      expect(await hear({ type: 'refund.created', ...token })).toEqual({ outcome: 'nothing' });
      expect(provider.calls.filter(({ name }) => name === 'listRefunds')).toEqual([]);
    });
  });

  it('is asked about again when Razorpay cannot say', async () => {
    await inTest(async (tx) => {
      const { paymentId, provider, refunds, hear } = await customer(tx);
      const refundId = provider.refundThere(paymentId, STARTER);
      provider.failure = { ok: false, kind: 'later', error: 'Razorpay was not reached' };
      const message = { type: 'refund.created', refundId, paymentId };
      await expect(hear(message)).rejects.toThrow('Razorpay was not reached');
      expect(await refunds()).toEqual([]);
      provider.failure = null;
      expect(await hear(message)).toEqual({ outcome: 'followed' });
      expect(await refunds()).toMatchObject([{ state: 'sent' }]);
    });
  });
});
