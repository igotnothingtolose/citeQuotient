import { closesAt, creditFor, startOfDay, taxOn, type Day } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimDocumentPrint,
  claimRefunds,
  delayRefund,
  issueCreditNote,
  issueInvoice,
  noteRefund,
  refundsOnTheWay,
  refuseRefund,
  uncreditedRefunds,
  type ProviderRefund,
} from '../src/pipeline';
import { inMaharashtra, ledgerOn } from './ledger';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  billWorkspace,
  createUser,
  fillGrownQueue,
  inRolledBackTransaction,
  refusal,
  runBeforeTruncate,
  type TestUser,
  type Tx,
} from './support';

// Money that goes back, and its credit note (step 15 sections 4.2 and 4.10; F8-17): who decides it, when our
// books have it, and what it does to the plan. In a financial year far ahead, where no other test counts.
// Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const DAY: Day = '2063-12-21';
const { noon: NOON, later, customer, paid } = ledgerOn(DAY);
const TOTAL = 1_179_882;

async function founder(tx: Tx): Promise<TestUser> {
  const person = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${person.id})`;
  return person;
}

/** A founder's click on /admin. */
const giveBack = (
  tx: Tx,
  by: TestUser,
  paymentId: string,
  amountMinor: number | null = TOTAL,
  {
    reason = 'Agreed with the customer',
    endPlan = false,
  }: { reason?: string | null; endPlan?: boolean } = {},
) =>
  asUser(
    tx,
    by,
    (as) => as<{ id: string }[]>`
      select public.admin_refund_payment(${paymentId}, ${amountMinor}, ${reason}, ${endPlan}) as id`,
  ).then(([row]) => row!.id);

/** What the provider says of a refund of this payment. */
async function says(tx: Tx, paymentId: string, over: Partial<ProviderRefund> = {}): Promise<ProviderRefund> {
  const [row] = await tx<{ id: string }[]>`
    select provider_payment_id as id from public.payments where id = ${paymentId}`;
  const id = `rfnd_${paymentId.slice(0, 8)}`;
  return {
    id,
    reference: null,
    paymentId: row!.id,
    state: 'pending',
    amountMinor: TOTAL,
    createdAt: NOON,
    ...over,
  };
}

const refunds = async (tx: Tx, paymentId: string) => [
  ...(await tx`
    select state, amount_minor::float8 as amount, reason, provider_refund_id as theirs, sent_at, settled_at, error
    from public.refunds where payment_id = ${paymentId} order by settled_at, id`),
];
const refunded = async (tx: Tx, paymentId: string) => {
  const [row] = await tx<{ minor: number }[]>`
    select refunded_minor::float8 as minor from public.payments where id = ${paymentId}`;
  return row!.minor;
};
const log = async (tx: Tx, workspaceId: string) => [
  ...(await tx`
    select action, actor_id, details from public.audit_log
    where workspace_id = ${workspaceId} and action ~ '^(payment|credit_note|subscription)[.]' order by id`),
];

describe('a refund (section 4.10)', () => {
  it('is a founder’s to decide, for no more than is left of the payment', () =>
    inTest(async (tx) => {
      const { owner, id } = await customer(tx);
      const payment = await paid(tx, id);
      const by = await founder(tx);
      const hint = async (...asked: Parameters<typeof giveBack>) => (await refusal(giveBack(...asked))).hint;
      expect(await hint(tx, owner, payment)).toBe('not_founder');
      expect(await hint(tx, by, id)).toBe('payment_unknown');
      for (const amount of [null, 0, 99, TOTAL + 1])
        expect(await hint(tx, by, payment, amount), String(amount)).toBe('refund_amount');
      for (const reason of [null, '  ', 'x'.repeat(201)])
        expect(await hint(tx, by, payment, TOTAL, { reason })).toBe('refund_reason');

      const first = await giveBack(tx, by, payment, 500_000, { reason: ' Two weeks \n less ' });
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'requested', amount: 500_000, reason: 'Two weeks less' },
      ]);
      // Nothing is given back yet, and nobody asks for more of it meanwhile.
      expect(await refunded(tx, payment)).toBe(0);
      expect(await hint(tx, by, payment, 100)).toBe('refund_under_way');
      await noteRefund(tx, await says(tx, payment, { reference: first, amountMinor: 500_000 }), NOON);
      expect(await hint(tx, by, payment, TOTAL - 499_999)).toBe('refund_amount');
      await giveBack(tx, by, payment, TOTAL - 500_000);
    }));

  it('comes too late after 6 months, when the provider gives nothing back', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const by = await founder(tx);
      const minutes = (months: number) =>
        Math.round((Date.now() - months * 31 * 86_400_000 - NOON.getTime()) / 60_000);
      const old = await paid(tx, id, { minutes: minutes(7) });
      const recent = await paid(tx, id, { minutes: minutes(5) });
      expect((await refusal(giveBack(tx, by, old))).hint).toBe('refund_too_late');
      await giveBack(tx, by, recent);
      const listed = await asUser(
        tx,
        by,
        (as) => as`
        select id, refunds from public.admin_payments() where workspace_id = ${id}`,
      );
      expect(listed).toMatchObject([{ id: recent, refunds: [{ state: 'requested', amount_minor: TOTAL }] }]);
    }));

  it('is in our books once the provider has taken it on, however often it says so', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const by = await founder(tx);
      const refund = await says(tx, payment, { reference: await giveBack(tx, by, payment) });
      expect(await noteRefund(tx, refund, later(1))).toBe('taken');
      expect(await noteRefund(tx, refund, later(2))).toBe('known');
      expect(await refunded(tx, payment)).toBe(TOTAL);
      expect(await refundsOnTheWay(tx)).toContain(refund.paymentId);
      expect(await noteRefund(tx, { ...refund, state: 'done' }, later(3))).toBe('known');
      expect(await noteRefund(tx, { ...refund, state: 'done' }, later(4))).toBe('known');
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'done', theirs: refund.id, sent_at: NOON, settled_at: later(3), error: null },
      ]);
      expect(await refundsOnTheWay(tx)).not.toContain(refund.paymentId);
      expect(await refunded(tx, payment)).toBe(TOTAL);
      expect(await log(tx, id)).toEqual([{ action: 'payment.refunded', actor_id: by.id, details: {} }]);
    }));

  it('that the provider refuses changes nothing in them, and can be asked for again', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const by = await founder(tx);
      const first = await giveBack(tx, by, payment);
      await delayRefund(tx, first, 'Razorpay was not reached');
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'requested', error: 'Razorpay was not reached' },
      ]);
      await refuseRefund(tx, first, 'Not enough balance', later(1));
      const second = await giveBack(tx, by, payment);
      expect(
        await noteRefund(tx, await says(tx, payment, { reference: second, state: 'failed' }), later(2)),
      ).toBe('lost');
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'refused', error: 'Not enough balance', theirs: null },
        { state: 'refused', error: 'Razorpay could not complete it', theirs: null },
      ]);
      expect(await refunded(tx, payment)).toBe(0);
      expect(await uncreditedRefunds(tx, 100)).toEqual([]);
      // The answer to the first got lost: the provider had done it after all.
      expect(await noteRefund(tx, await says(tx, payment, { reference: first }), later(3))).toBe('taken');
      expect(await refunded(tx, payment)).toBe(TOTAL);
    }));

  it('that does not reach the customer stays in them: the money is still owed', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const refund = await says(tx, payment, {
        reference: await giveBack(tx, await founder(tx), payment),
      });
      await noteRefund(tx, refund, NOON);
      expect(await noteRefund(tx, { ...refund, state: 'failed' }, later(60))).toBe('lost');
      expect(await noteRefund(tx, { ...refund, state: 'failed' }, later(61))).toBe('known');
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'returned', settled_at: later(60), error: 'Razorpay could not complete it' },
      ]);
      expect(await refunded(tx, payment)).toBe(TOTAL);
    }));

  it('that somebody made on the provider’s own site is taken in, so it is not given back twice', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const refund = await says(tx, payment, { amountMinor: 1_000_000, reference: 'typed by hand' });
      expect(await noteRefund(tx, { ...refund, state: 'failed' }, NOON)).toBe('known');
      expect(await refunds(tx, payment)).toEqual([]);
      expect(await noteRefund(tx, refund, NOON)).toBe('taken');
      expect(await noteRefund(tx, refund, NOON)).toBe('known');
      expect(await refunds(tx, payment)).toMatchObject([
        { state: 'sent', amount: 1_000_000, reason: 'Refunded by our team', theirs: refund.id },
      ]);
      expect((await refusal(giveBack(tx, await founder(tx), payment))).hint).toBe('refund_amount');
      expect(await log(tx, id)).toEqual([{ action: 'payment.refunded', actor_id: null, details: {} }]);
      expect(await noteRefund(tx, { ...refund, paymentId: 'pay_SomebodyElse' }, NOON)).toBe('known');
    }));

  it('is asked for once a minute later each time, a few at a time', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const by = await founder(tx);
      const ids = await fillGrownQueue(tx, 'refunds', async (refund) => {
        const payment = await paid(tx, id);
        await tx`insert into public.refunds (id, workspace_id, payment_id, amount_minor, reason, requested_by)
                 values (${refund}, ${id}, ${payment}, 100, 'A test', ${by.id})`;
      });
      const claim = async (minutes: number, limit: number) =>
        (await claimRefunds(tx, limit, later(minutes))).map((refund) => refund.id).sort();
      expect([await claim(0, 2), await claim(0, 2), await claim(0, 2)]).toEqual([
        ids.slice(0, 2),
        ids.slice(2, 4),
        ids.slice(4),
      ]);
      expect(await claim(0, 5)).toEqual([]);
      expect(await claim(1, 5)).toEqual(ids);
      expect(await claim(2, 5)).toEqual([]);
      expect(await claim(3, 5)).toEqual(ids);
    }));
});

describe('the plan of a payment that is given back', () => {
  const subscription = async (tx: Tx, id: string) => {
    const [row] = await tx`
      select s.status, s.cancel_at_period_end, s.period_start, s.period_end, s.paid_until, s.closes_at,
             s.next_plan_id, s.provider_subscription_id as mandate, w.plan_ends_at
      from public.subscriptions s join public.workspaces w on w.id = s.workspace_id
      where s.workspace_id = ${id}`;
    return row;
  };
  const refundOf = async (tx: Tx, payment: string, by: TestUser, endPlan: boolean) =>
    noteRefund(
      tx,
      await says(tx, payment, { reference: await giveBack(tx, by, payment, TOTAL, { endPlan }) }),
      NOON,
    );

  it('goes on unless a founder said that it ends', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const period = await billWorkspace(tx, id, { from: DAY });
      const before = await subscription(tx, id);
      await refundOf(tx, payment, await founder(tx), false);
      expect(await subscription(tx, id)).toEqual(before);
      expect(before).toMatchObject({ status: 'active', paid_until: period.end });
    }));

  it('ends at once, and its data is kept for 30 days', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const by = await founder(tx);
      const period = await billWorkspace(tx, id, { from: DAY, next: { plan: 'brand', interval: 'month' } });
      await refundOf(tx, payment, by, true);
      expect(await subscription(tx, id)).toEqual({
        status: 'cancelled',
        cancel_at_period_end: true,
        period_start: period.start,
        period_end: NOON,
        paid_until: period.start,
        closes_at: closesAt(NOON),
        next_plan_id: null,
        mandate: null,
        plan_ends_at: NOON,
      });
      expect(await log(tx, id)).toMatchObject([
        { action: 'payment.refunded', actor_id: by.id },
        { action: 'subscription.ended', actor_id: null },
      ]);
    }));

  it('runs to the end of the period before, when the money was for the next one', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const by = await founder(tx);
      const current = await billWorkspace(tx, id, { from: '2063-11-21' });
      expect(current.end).toEqual(startOfDay(DAY));
      // The renewal was paid four days ahead.
      const payment = await paid(tx, id, { minutes: -4 * 24 * 60 });
      const at = later(-3 * 24 * 60);
      await tx`update public.subscriptions set paid_until = ${startOfDay('2064-01-21')} where workspace_id = ${id}`;
      const reference = await giveBack(tx, by, payment, TOTAL, { endPlan: true });
      await noteRefund(tx, await says(tx, payment, { reference }), at);
      expect(await subscription(tx, id)).toMatchObject({
        status: 'active',
        cancel_at_period_end: true,
        period_end: current.end,
        paid_until: current.end,
        plan_ends_at: current.end,
        closes_at: null,
        mandate: null,
      });
      expect((await log(tx, id)).at(-1)).toEqual({
        action: 'subscription.cancelled',
        actor_id: by.id,
        details: { access_until: current.end.toISOString(), refunded: true },
      });
    }));

  it('that was over already stays as it was', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await billWorkspace(tx, id, { from: '2063-11-21', status: 'cancelled' });
      const before = await subscription(tx, id);
      await refundOf(tx, payment, await founder(tx), true);
      expect(await subscription(tx, id)).toEqual(before);
    }));
});

describe('a credit note (F8-17)', () => {
  const notes = async (tx: Tx, paymentId: string) => [
    ...(await tx`
      select n.number, n.issued_on::text as issued_on, n.refunded_on::text as refunded_on, n.reason,
             n.net_minor::float8 as net, n.igst_minor::float8 as igst, n.total_minor::float8 as total
      from public.credit_notes n join public.refunds r on r.id = n.refund_id
      where r.payment_id = ${paymentId} order by n.sequence`),
  ];
  /** A refund of the payment that our books have, by hand at the provider. */
  const given = async (tx: Tx, payment: string, amountMinor: number, id: string) => {
    await noteRefund(tx, await says(tx, payment, { id, amountMinor }), NOON);
    const [row] = await tx<{ id: string }[]>`
      select id from public.refunds where provider_refund_id = ${id}`;
    return row!.id;
  };

  it('takes back what was refunded with its tax, bit by bit until nothing of the invoice is left', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      expect(await issueInvoice(tx, payment, NOON)).toBe('INV/2063-64/0001');
      const [one, two] = [
        await given(tx, payment, 500_000, 'rfnd_one'),
        await given(tx, payment, TOTAL - 500_000, 'rfnd_two'),
      ];
      expect((await uncreditedRefunds(tx, 100)).sort()).toEqual([one, two].sort());
      expect(await issueCreditNote(tx, one, later(1))).toBe('CN/2063-64/0001');
      expect(await issueCreditNote(tx, one, later(1))).toBeNull();
      expect(await uncreditedRefunds(tx, 100)).toEqual([two]);
      expect(await issueCreditNote(tx, two, startOfDay('2064-04-01'))).toBe('CN/2064-65/0001');
      const charge = taxOn(999_900, inMaharashtra);
      const [first, rest] = [creditFor(charge, 0, 500_000), creditFor(charge, 500_000, TOTAL - 500_000)];
      const reason = 'Refunded by our team';
      expect(await notes(tx, payment)).toEqual([
        {
          number: 'CN/2063-64/0001',
          issued_on: DAY,
          refunded_on: DAY,
          reason,
          net: first.net,
          igst: first.igst,
          total: 500_000,
        },
        {
          number: 'CN/2064-65/0001',
          issued_on: '2064-04-01',
          refunded_on: DAY,
          reason,
          net: rest.net,
          igst: rest.igst,
          total: TOTAL - 500_000,
        },
      ]);
      expect(first.net + rest.net).toBe(999_900);
      expect((await log(tx, id)).at(-1)).toEqual({
        action: 'credit_note.issued',
        actor_id: null,
        details: { number: 'CN/2064-65/0001', invoice: 'INV/2063-64/0001' },
      });
    }));

  it('waits for its invoice, and money that paid for nothing needs none', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const [payment, stray] = [await paid(tx, id), await paid(tx, id, { applied: false })];
      const [ours, other] = [
        await given(tx, payment, TOTAL, 'rfnd_a'),
        await given(tx, stray, TOTAL, 'rfnd_b'),
      ];
      expect(await uncreditedRefunds(tx, 100)).toEqual([]);
      expect(await issueCreditNote(tx, ours, NOON)).toBeNull();
      await issueInvoice(tx, payment, NOON);
      expect(await uncreditedRefunds(tx, 100)).toEqual([ours]);
      expect(await issueCreditNote(tx, ours, NOON)).toBe('CN/2063-64/0001');
      expect(await issueCreditNote(tx, other, NOON)).toBeNull();
    }));

  it('is printed as its invoice reads, with what it takes back of it', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      await issueCreditNote(tx, await given(tx, payment, 500_000, 'rfnd_c'), later(1));
      const job = await claimDocumentPrint(tx, 'credit_note', new Date());
      expect(job).toMatchObject({ kind: 'credit_note', number: 'CN/2063-64/0001', attempt: 1 });
      const [opened] = await asAnon(tx, (as) => as`select public.printable_invoice(${job!.token}) as page`);
      expect(opened!.page).toMatchObject({
        number: 'CN/2063-64/0001',
        buyer_name: 'Northlight Digital LLP',
        total_minor: 500_000,
        paid_on: DAY,
        credits: { number: 'INV/2063-64/0001', issued_on: DAY, reason: 'Refunded by our team' },
      });
      const invoice = await claimDocumentPrint(tx, 'invoice', new Date());
      const [other] = await asAnon(
        tx,
        (as) => as`select public.printable_invoice(${invoice!.token}) as page`,
      );
      expect(other!.page).toMatchObject({ number: 'INV/2063-64/0001', credits: null });
      expect(Object.keys(other!.page as object).sort()).toEqual(Object.keys(opened!.page as object).sort());
    }));

  it('and the refund stay as they were made, and outlive the workspace', () =>
    inTest(async (tx) => {
      const { owner, id } = await customer(tx);
      const by = await founder(tx);
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      const refund = await given(tx, payment, 500_000, 'rfnd_d');
      await issueCreditNote(tx, refund, NOON);
      const attempts = [
        (as: Tx) => as`update public.refunds set amount_minor = 1 where id = ${refund}`,
        (as: Tx) => as`delete from public.refunds where id = ${refund}`,
        (as: Tx) => as`update public.credit_notes set reason = 'Another' where refund_id = ${refund}`,
        (as: Tx) => as`delete from public.credit_notes where refund_id = ${refund}`,
      ];
      for (const attempt of attempts)
        expect(await refusal(tx.savepoint((sp) => attempt(sp)))).toMatchObject({ hint: 'ledger_kept' });
      expect(await runBeforeTruncate(tx, 'refunds')).toEqual(['keep_record']);
      expect(await runBeforeTruncate(tx, 'credit_notes')).toEqual(['keep_record']);

      // The Owner reads the note; an Admin reads nothing, and nobody how the refund went at the provider.
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      const read = (user: TestUser) =>
        asUser(tx, user, (as) => as`select number from public.credit_notes where workspace_id = ${id}`);
      expect([...(await read(owner))]).toEqual([{ number: 'CN/2063-64/0001' }]);
      expect([...(await read(admin))]).toEqual([]);
      await expect(asUser(tx, owner, (as) => as`select state from public.refunds`)).rejects.toMatchObject({
        code: '42501',
      });

      await tx`delete from public.workspaces where id = ${id}`;
      expect(await notes(tx, payment)).toHaveLength(1);
      const listed = await asUser(
        tx,
        by,
        (as) => as`select workspace_name, invoice_number, plan_runs, refunds
                   from public.admin_payments() where id = ${payment}`,
      );
      expect(listed).toMatchObject([
        {
          workspace_name: 'Northlight Digital LLP',
          invoice_number: 'INV/2063-64/0001',
          plan_runs: false,
          refunds: [{ state: 'sent', credit_note: 'CN/2063-64/0001' }],
        },
      ]);
      // What is left of the payment can still go back to its customer.
      const reference = await giveBack(tx, by, payment, TOTAL - 500_000, { endPlan: true });
      expect((await claimRefunds(tx, 5, NOON)).map((asked) => asked.id)).toEqual([reference]);
      const rest = await says(tx, payment, { id: 'rfnd_e', reference, amountMinor: TOTAL - 500_000 });
      expect(await noteRefund(tx, rest, NOON)).toBe('taken');
      expect(await issueCreditNote(tx, reference, NOON)).toBe('CN/2063-64/0002');
    }));
});
