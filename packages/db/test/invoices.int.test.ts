import { randomUUID } from 'node:crypto';
import { periodFrom, startOfDay, taxOn, type Currency, type Day, type Taxed } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  atomic,
  claimInvoicePrint,
  issueInvoice,
  saveInvoicePrint,
  uninvoicedPayments,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  openPayments,
  refusal,
  runBeforeTruncate,
  type Tx,
} from './support';

// Our invoices (step 15 section 4.3; F8-09, F8-10, F8-15, F8-17): their numbers, whom they name and what
// may never change. In a financial year far ahead, where no other test counts. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const DAY: Day = '2061-12-21';
const NOON = new Date(startOfDay(DAY).getTime() + 12 * 3_600_000);
const later = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

const inMaharashtra = { sellerState: '09', country: 'IN', state: '27' };

/** A workspace that has given its billing details: in Pune, or abroad. */
async function customer(tx: Tx, country = 'IN', name = 'Northlight Digital') {
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, 'agency', name, 'trial');
  await tx`update public.workspaces set billing_country = ${country} where id = ${id}`;
  await openPayments(tx, id, NOON);
  return { owner, id };
}

interface Paid {
  readonly charge?: Taxed;
  readonly currency?: Currency;
  readonly applied?: boolean;
  readonly minutes?: number;
}

/** A payment as the worker writes it into the ledger. */
async function paid(tx: Tx, workspaceId: string, over: Paid = {}): Promise<string> {
  const { charge = taxOn(999_900, inMaharashtra), currency = 'INR', applied = true, minutes = 0 } = over;
  const { start, end } = periodFrom(DAY, 'month');
  const [row] = await tx<{ id: string }[]>`
    insert into public.payments (workspace_id, applied, kind, plan_id, interval, founding, description, period_start,
                                 period_end, currency, tax_treatment, net_minor, cgst_minor, sgst_minor, igst_minor,
                                 total_minor, provider, provider_payment_id, method_label, paid_at)
    values (${workspaceId}, ${applied}, 'subscribe', 'starter', 'month', false,
            'Agency Starter, 21 Dec 2061 – 20 Jan 2062', ${start}, ${end}, ${currency}, ${charge.treatment},
            ${charge.net}, ${charge.cgst}, ${charge.sgst}, ${charge.igst}, ${charge.total}, 'razorpay',
            ${`pay_${randomUUID()}`}, 'Visa card ending 4366', ${later(minutes - 60)})
    returning id`;
  return row!.id;
}

const invoice = (tx: Tx, paymentId: string) =>
  tx`select *, issued_on::text as issued_on, paid_on::text as paid_on, net_minor::float8 as net_minor,
            cgst_minor::float8 as cgst_minor, sgst_minor::float8 as sgst_minor, igst_minor::float8 as igst_minor,
            total_minor::float8 as total_minor
     from public.invoices where payment_id = ${paymentId}`.then(([row]) => row);

/** What waits among these payments; other suites' payments are not looked at. */
const waiting = async (tx: Tx, ...payments: string[]) =>
  (await uninvoicedPayments(tx, NOON, 10_000))
    .filter(({ paymentId }) => payments.includes(paymentId))
    .map(({ paymentId, waits }) => [payments.indexOf(paymentId), waits]);

describe('an invoice’s number (F8-09)', () => {
  it('follows the one before it, whoever pays, and starts at 1 in a new financial year', () =>
    inTest(async (tx) => {
      const [one, two] = [await customer(tx), await customer(tx, 'IN', 'Corvana')];
      const first = await paid(tx, one.id);
      const second = await paid(tx, two.id);
      const third = await paid(tx, one.id);
      expect(await issueInvoice(tx, first, NOON)).toBe('INV/2061-62/0001');
      expect(await issueInvoice(tx, second, NOON)).toBe('INV/2061-62/0002');
      const lastDay = new Date(startOfDay('2062-04-01').getTime() - 1);
      expect(await issueInvoice(tx, third, lastDay)).toBe('INV/2061-62/0003');
      const next = await paid(tx, two.id);
      expect(await issueInvoice(tx, next, startOfDay('2062-04-01'))).toBe('INV/2062-63/0001');
      expect(await invoice(tx, next)).toMatchObject({ issued_on: '2062-04-01', sequence: 1 });
    }));

  it('is given once: a payment has one invoice, and one that paid for nothing has none', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const [ours, stray] = [await paid(tx, id), await paid(tx, id, { applied: false })];
      expect(await waiting(tx, ours, stray)).toEqual([[0, null]]);
      expect(await issueInvoice(tx, ours, NOON)).toBe('INV/2061-62/0001');
      expect(await issueInvoice(tx, ours, NOON)).toBeNull();
      expect(await issueInvoice(tx, stray, NOON)).toBeNull();
      expect(await waiting(tx, ours, stray)).toEqual([]);
      const [counter] = await tx`
        select last from private.document_counters where series = 'invoice' and financial_year = '2061-62'`;
      expect(counter).toEqual({ last: 1 });
    }));

  it('is not lost with a worker that stops in the middle: no gap', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      const stopped = atomic(tx, async (half) => {
        expect(await issueInvoice(half, payment, NOON)).toBe('INV/2061-62/0001');
        throw new Error('the worker stopped');
      });
      await expect(stopped).rejects.toThrow('the worker stopped');
      expect(await invoice(tx, payment)).toBeUndefined();
      expect(await issueInvoice(tx, payment, NOON)).toBe('INV/2061-62/0001');
    }));

  it('ends at 9999, where GST’s 16 characters do', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await tx`insert into private.document_counters values ('invoice', '2061-62', 9998)`;
      expect(await issueInvoice(tx, await paid(tx, id), NOON)).toBe('INV/2061-62/9999');
      const one = await paid(tx, id);
      await expect(issueInvoice(tx, one, NOON)).rejects.toThrow('document_counters_last_check');
      expect(await waiting(tx, one)).toEqual([[0, null]]);
    }));
});

describe('what an invoice says', () => {
  it('names both sides as they are that day, whatever changes afterwards', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await tx`update public.billing_details set gstin = '27AAKFN4821M1ZV', gstin_status = 'unchecked'
               where workspace_id = ${id}`;
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      await tx`update public.billing_details set legal_name = 'Another LLP', gstin = null, gstin_status = null
               where workspace_id = ${id}`;
      await tx`update public.seller_details set legal_name = 'Another Company', sac = '998315'`;
      expect(await invoice(tx, payment)).toMatchObject({
        workspace_id: id,
        number: 'INV/2061-62/0001',
        issued_on: DAY,
        seller_name: 'Example Software Private Limited',
        seller_state: '09',
        seller_gstin: '09AAAAA0000A1Z5',
        seller_email: 'billing@example.com',
        sac: '998314',
        buyer_name: 'Northlight Digital LLP',
        buyer_address: '4 Example Lane, Pune',
        buyer_country: 'IN',
        buyer_state: '27',
        buyer_gstin: '27AAKFN4821M1ZV',
        lut_arn: null,
        description: 'Agency Starter, 21 Dec 2061 – 20 Jan 2062',
        currency: 'INR',
        tax_treatment: 'igst',
        net_minor: 999_900,
        igst_minor: 179_982,
        total_minor: 1_179_882,
        method_label: 'Visa card ending 4366',
        paid_on: DAY,
        printed_at: null,
      });
      const [entry] = await tx`
        select actor_id, action, details from public.audit_log where workspace_id = ${id} order by id desc limit 1`;
      expect(entry).toEqual({
        actor_id: null,
        action: 'invoice.issued',
        details: { number: 'INV/2061-62/0001' },
      });
    }));

  it('is an export with our Letter of Undertaking for a customer abroad (F8-10)', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx, 'GB', 'Kettle & Key Agency');
      const charge = taxOn(11_900, { sellerState: '09', country: 'GB', state: null });
      const payment = await paid(tx, id, { charge, currency: 'USD' });
      await issueInvoice(tx, payment, NOON);
      expect(await invoice(tx, payment)).toMatchObject({
        buyer_country: 'GB',
        buyer_state: null,
        buyer_gstin: null,
        lut_arn: 'AD0900000000000',
        tax_treatment: 'export_lut',
        net_minor: 11_900,
        total_minor: 11_900,
      });
    }));

  it('follows a state that was corrected after the page was opened, to the same total', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await tx`update public.billing_details set state = '09' where workspace_id = ${id}`;
      await issueInvoice(tx, payment, NOON);
      expect(await invoice(tx, payment)).toMatchObject({
        buyer_state: '09',
        tax_treatment: 'cgst_sgst',
        cgst_minor: 89_991,
        sgst_minor: 89_991,
        igst_minor: 0,
        total_minor: 1_179_882,
      });
    }));

  it.each([
    ['that the GST portal lists as inactive', '27AAKFN4821M1ZV', 'inactive'],
    ['with a mistyped character', '27AAKFN4821M1ZQ', 'unchecked'],
  ])('leaves out a GSTIN %s: business-to-consumer (F8-17)', (_why, gstin, status) =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await tx`update public.billing_details set gstin = ${gstin}, gstin_status = ${status}
               where workspace_id = ${id}`;
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      expect(await invoice(tx, payment)).toMatchObject({ buyer_gstin: null, buyer_state: '27' });
    }),
  );
});

describe('an invoice that cannot be written yet', () => {
  it('waits without a number, and holds up nobody else’s', () =>
    inTest(async (tx) => {
      const [abroad, home] = [await customer(tx, 'GB'), await customer(tx, 'IN', 'Corvana')];
      const charge = taxOn(11_900, { sellerState: '09', country: 'GB', state: null });
      const [exported, sold] = [
        await paid(tx, abroad.id, { charge, currency: 'USD' }),
        await paid(tx, home.id, { minutes: 5 }),
      ];
      await tx`delete from public.seller_luts where financial_year = '2061-62'`;
      // The one that can be written comes first, though it was paid later.
      expect(await waiting(tx, exported, sold)).toEqual([
        [1, null],
        [0, 'lut'],
      ]);
      expect(await issueInvoice(tx, exported, NOON)).toBeNull();
      expect(await issueInvoice(tx, sold, NOON)).toBe('INV/2061-62/0001');

      await tx`insert into public.seller_luts (financial_year, arn) values ('2061-62', 'AD0900000000001')`;
      expect(await waiting(tx, exported, sold)).toEqual([[0, null]]);
      expect(await issueInvoice(tx, exported, NOON)).toBe('INV/2061-62/0002');
      expect(await invoice(tx, exported)).toMatchObject({ lut_arn: 'AD0900000000001' });
    }));

  it('says which details are missing', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await tx`delete from public.billing_details where workspace_id = ${id}`;
      expect(await waiting(tx, payment)).toEqual([[0, 'buyer']]);
      expect(await issueInvoice(tx, payment, NOON)).toBeNull();
      await tx`delete from public.seller_details`;
      expect(await waiting(tx, payment)).toEqual([[0, 'seller']]);
      expect(await issueInvoice(tx, payment, NOON)).toBeNull();
    }));
});

describe('an invoice that was issued', () => {
  it('cannot be changed or taken out, not even by the worker', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      const attempts = [
        (as: Tx) => as`update public.invoices set buyer_name = 'Another LLP' where payment_id = ${payment}`,
        (as: Tx) => as`
          update public.invoices set total_minor = 0, print_attempts = 1 where payment_id = ${payment}`,
        (as: Tx) => as`delete from public.invoices where payment_id = ${payment}`,
      ];
      for (const attempt of attempts)
        expect(await refusal(tx.savepoint((sp) => attempt(sp)))).toMatchObject({ hint: 'ledger_kept' });
      expect(await runBeforeTruncate(tx, 'invoices')).toEqual(['keep_record']);
    }));

  it('is the Owner’s to read, without the token its page is printed under (FD-15, SP-05)', () =>
    inTest(async (tx) => {
      const { owner, id } = await customer(tx);
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      await issueInvoice(tx, await paid(tx, id), NOON);
      const read = (user: typeof owner) =>
        asUser(tx, user, (as) => as`select number from public.invoices where workspace_id = ${id}`);
      expect([...(await read(owner))]).toEqual([{ number: 'INV/2061-62/0001' }]);
      expect([...(await read(admin))]).toEqual([]);
      await expect(
        asUser(tx, owner, (as) => as`select print_token from public.invoices`),
      ).rejects.toMatchObject({ code: '42501' });
    }));
});

describe('printing an invoice (F8-15)', () => {
  /** An invoice that is printed now, by the database's clock. */
  async function printing(tx: Tx) {
    const { id } = await customer(tx);
    const payment = await paid(tx, id);
    await issueInvoice(tx, payment, NOON);
    return { payment, claim: (at: Date) => claimInvoicePrint(tx, at) };
  }
  const page = (tx: Tx, token: string) =>
    asAnon(
      tx,
      (as) => as<{ page: Record<string, unknown> | null }[]>`
      select public.printable_invoice(${token}) as page`,
    ).then(([row]) => row!.page);

  it('opens its page to whoever has the token, until the PDF is stored', () =>
    inTest(async (tx) => {
      const { payment, claim } = await printing(tx);
      const now = new Date();
      const job = await claim(now);
      expect(job).toMatchObject({ number: 'INV/2061-62/0001', attempt: 1 });
      expect(job!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const opened = await page(tx, job!.token);
      expect(opened).toMatchObject({ number: 'INV/2061-62/0001', issued_on: DAY, total_minor: 1_179_882 });
      // Nothing in it says whose workspace it is, or how it is paid at the provider.
      expect(Object.keys(opened!).filter((name) => /_id$|^id$|token|print/.test(name))).toEqual([]);
      expect(await page(tx, 'x'.repeat(43))).toBeNull();

      expect(await saveInvoicePrint(tx, job!, now)).toBe(true);
      expect(await page(tx, job!.token)).toBeNull();
      expect(await claim(new Date(now.getTime() + 86_400_000))).toBeNull();
      expect(await invoice(tx, payment)).toMatchObject({ printed_at: now, print_token: null });
    }));

  it('closes it by itself five minutes on', () =>
    inTest(async (tx) => {
      const { claim } = await printing(tx);
      const job = await claim(new Date(Date.now() - 6 * 60_000));
      expect(await page(tx, job!.token)).toBeNull();
    }));

  it('starts again when a print does not come back: after two minutes, then every hour', () =>
    inTest(async (tx) => {
      const { claim } = await printing(tx);
      const first = await claim(NOON);
      expect(await claim(later(1))).toBeNull();
      const second = await claim(later(2));
      expect(second).toMatchObject({ id: first!.id, attempt: 2 });
      expect(second!.token).not.toBe(first!.token);
      // The first one came back after all: what it printed is not taken for the second.
      expect(await saveInvoicePrint(tx, first!, later(3))).toBe(false);
      expect(await claim(later(4))).toMatchObject({ attempt: 3 });
      expect(await claim(later(63))).toBeNull();
      const again = await claim(later(64));
      expect(again).toMatchObject({ attempt: 4 });
      expect(await saveInvoicePrint(tx, again!, later(65))).toBe(true);
    }));
});
