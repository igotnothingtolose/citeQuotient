import { RECONCILED_FLAG, startOfDay, taxOn, type Day } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  bookedDocuments,
  bookedMoney,
  issueCreditNote,
  issueInvoice,
  monthsToBook,
  noteRefund,
  saveBooks,
  writeFlag,
} from '../src/pipeline';
import { ledgerOn } from './ledger';
import {
  DATABASE_URL,
  asUser,
  createUser,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// The books of a month, for our accountant (step 15 section 4.3; F8-15): what is in them, and when they can
// be made. In a financial year far ahead, where no other test counts its documents. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const DAY: Day = '2067-12-21';
const MONTH = '2067-12';
const { noon: NOON, later, customer, paid } = ledgerOn(DAY);
const STARTER = 1_179_882;
const DAY_MINUTES = 24 * 60;

async function founder(tx: Tx): Promise<TestUser> {
  const person = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${person.id})`;
  return person;
}

const providerId = async (tx: Tx, paymentId: string): Promise<string> => {
  const [row] = await tx<{ id: string }[]>`
    select provider_payment_id as id from public.payments where id = ${paymentId}`;
  return row!.id;
};

/** Money that went back at the provider, a day after it came in. */
async function givenBack(tx: Tx, paymentId: string, amountMinor: number, minutes = DAY_MINUTES) {
  const id = `rfnd_${paymentId.slice(0, 8)}`;
  await noteRefund(
    tx,
    {
      id,
      reference: null,
      paymentId: await providerId(tx, paymentId),
      state: 'done',
      amountMinor,
      createdAt: later(minutes),
    },
    later(minutes),
  );
  const [row] = await tx<{ id: string }[]>`
    select id from public.refunds where provider_refund_id = ${id}`;
  return { id: row!.id, theirs: id };
}

const print = async (tx: Tx) => {
  await tx`update public.invoices set printed_at = ${NOON} where financial_year = '2067-68'`;
  await tx`update public.credit_notes set printed_at = ${NOON} where financial_year = '2067-68'`;
};

describe('what is in the books of a month', () => {
  it('is its invoices and credit notes, in the order of their numbers', () =>
    inTest(async (tx) => {
      const home = await customer(tx);
      const abroad = await customer(tx, 'GB', 'Kettle & Key');
      const first = await paid(tx, home.id);
      const second = await paid(tx, abroad.id, {
        charge: taxOn(11_900, { sellerState: '09', country: 'GB', state: null }),
        currency: 'USD',
        minutes: 1,
      });
      await issueInvoice(tx, first, NOON);
      await issueInvoice(tx, second, later(1));
      const back = await givenBack(tx, first, 118_000);
      await issueCreditNote(tx, back.id, later(DAY_MINUTES));

      const documents = await bookedDocuments(tx, MONTH);
      expect(documents).toEqual([
        {
          id: expect.any(String) as unknown,
          kind: 'invoice',
          number: 'INV/2067-68/0001',
          issued_on: DAY,
          invoice_number: null,
          invoice_issued_on: null,
          reason: null,
          buyer_name: 'Northlight Digital LLP',
          buyer_country: 'IN',
          buyer_state: '27',
          buyer_gstin: null,
          lut_arn: null,
          sac: '998314',
          description: 'Agency Starter, 21 Dec 2067 – 20 Jan 2068',
          currency: 'INR',
          tax_treatment: 'igst',
          net_minor: 999_900,
          cgst_minor: 0,
          sgst_minor: 0,
          igst_minor: 179_982,
          total_minor: STARTER,
          method_label: 'Visa card ending 4366',
          settled_on: DAY,
          provider_id: await providerId(tx, first),
        },
        expect.objectContaining({
          kind: 'invoice',
          number: 'INV/2067-68/0002',
          buyer_country: 'GB',
          buyer_state: null,
          lut_arn: 'AD0900000000000',
          currency: 'USD',
          tax_treatment: 'export_lut',
          igst_minor: 0,
          total_minor: 11_900,
        }) as unknown,
        // The amounts of the note are what went back, not those of its invoice.
        expect.objectContaining({
          kind: 'credit_note',
          number: 'CN/2067-68/0001',
          issued_on: '2067-12-22',
          invoice_number: 'INV/2067-68/0001',
          invoice_issued_on: DAY,
          reason: 'Refunded by our team',
          buyer_name: 'Northlight Digital LLP',
          net_minor: 100_000,
          igst_minor: 18_000,
          total_minor: 118_000,
          settled_on: '2067-12-22',
          provider_id: back.theirs,
        }) as unknown,
      ]);
      expect(await bookedDocuments(tx, '2067-11')).toEqual([]);
    }));

  it('is the money that came in, with what the provider kept, and what went back', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      // Razorpay's fee as it tells it: ₹352.78, and ₹63.50 GST on it.
      await tx`update public.payments set fee_currency = 'INR', fee_minor = 41_628, fee_tax_minor = 6_350
               where id = ${payment}`;
      const stray = await paid(tx, id, { applied: false, minutes: 5 });
      const returned = await givenBack(tx, stray, STARTER, 60);
      await tx`update public.refunds set state = 'returned', error = 'The account is closed'
               where id = ${returned.id}`;

      const line = {
        day: DAY,
        currency: 'INR',
        buyer_name: 'Northlight Digital LLP',
        method_label: 'Visa card ending 4366',
        returned: false,
      };
      expect(await bookedMoney(tx, MONTH)).toMatchObject([
        {
          ...line,
          amount_minor: STARTER,
          provider_id: await providerId(tx, payment),
          document: 'INV/2067-68/0001',
          applied: true,
          fee_currency: 'INR',
          fee_minor: 35_278,
          fee_tax_minor: 6_350,
        },
        // It paid for nothing: no invoice names a customer, and its fee is not known yet.
        {
          ...line,
          buyer_name: null,
          amount_minor: STARTER,
          provider_id: await providerId(tx, stray),
          document: null,
          applied: false,
          fee_currency: null,
          fee_minor: null,
          fee_tax_minor: null,
        },
        {
          ...line,
          buyer_name: null,
          amount_minor: -STARTER,
          provider_id: returned.theirs,
          document: null,
          applied: false,
          fee_minor: null,
          returned: true,
        },
      ]);
    }));

  it('begins and ends at midnight in India', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const start = startOfDay('2067-12-01').getTime();
      const end = startOfDay('2068-01-01').getTime();
      const at = (moment: number) => ({ minutes: (moment - NOON.getTime()) / 60_000 + 60 });
      const inside = [await paid(tx, id, at(start)), await paid(tx, id, at(end - 1000))];
      const outside = [await paid(tx, id, at(start - 1000)), await paid(tx, id, at(end))];
      const listed = (await bookedMoney(tx, MONTH)).map(({ provider_id }) => provider_id);
      expect(listed).toEqual([await providerId(tx, inside[0]!), await providerId(tx, inside[1]!)]);
      expect((await bookedMoney(tx, '2067-11')).map((line) => line.provider_id)).toEqual([
        await providerId(tx, outside[0]!),
      ]);
      // An invoice has the date of the day it is written on, however late its payment came.
      await issueInvoice(tx, inside[1]!, new Date(end + 3_000));
      expect(await bookedDocuments(tx, MONTH)).toEqual([]);
      expect(await bookedDocuments(tx, '2068-01')).toMatchObject([
        { issued_on: '2068-01-01', settled_on: '2067-12-31' },
      ]);
    }));
});

describe('when the books of a month can be made', () => {
  const ours = async (tx: Tx) => (await monthsToBook(tx)).filter((month) => month.startsWith('2067'));
  const compared = (tx: Tx, at: Date) => writeFlag(tx, RECONCILED_FLAG, { mandates: 0 }, at);
  /** 03:00 in India, when the ledger is compared with the provider's. */
  const night = (day: Day) => new Date(startOfDay(day).getTime() + 3 * 3_600_000);

  it('is once it is over, compared with the provider and printed, and then never again', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await issueInvoice(tx, await paid(tx, id), NOON);
      await print(tx);
      await compared(tx, night('2067-12-31'));
      expect(await ours(tx)).toEqual([]);
      // The comparison leaves out the last hour, so one just after midnight has not seen all of the month.
      await compared(tx, new Date(startOfDay('2068-01-01').getTime() + 59 * 60_000));
      expect(await ours(tx)).toEqual([]);
      await compared(tx, night('2068-01-01'));
      expect(await ours(tx)).toEqual([MONTH]);

      await tx`update public.invoices set printed_at = null where workspace_id = ${id}`;
      expect(await ours(tx)).toEqual([]);
      await print(tx);
      await saveBooks(tx, { month: MONTH, bytes: 48_213 }, night('2068-01-01'));
      expect(await ours(tx)).toEqual([]);
      // Another worker that made the same file has nothing to add.
      await saveBooks(tx, { month: MONTH, bytes: 1 }, night('2068-01-02'));
      const kept =
        await tx`select bytes::int as bytes, made_at from public.monthly_books where month = ${MONTH}`;
      expect([...kept]).toEqual([{ bytes: 48_213, made_at: night('2068-01-01') }]);
    }));

  it('is never while the ledger has not been compared at all', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await issueInvoice(tx, await paid(tx, id), NOON);
      await print(tx);
      await tx`delete from public.ops_flags where key = ${RECONCILED_FLAG}`;
      expect(await monthsToBook(tx)).toEqual([]);
    }));

  it('includes a month in which money came in and nothing was written', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      await paid(tx, id, { applied: false });
      await compared(tx, night('2068-01-01'));
      expect(await ours(tx)).toEqual([MONTH]);
    }));
});

describe('the founders’ list of months', () => {
  const listed = async (tx: Tx, by: TestUser) =>
    (await asUser(tx, by, (as) => as`select * from public.admin_books() where month like '2067-%'`)).map(
      (row) => ({ ...row }),
    );

  it('counts what is in each, and what has no PDF yet', () =>
    inTest(async (tx) => {
      const { owner, id } = await customer(tx);
      const by = await founder(tx);
      const payment = await paid(tx, id);
      await issueInvoice(tx, payment, NOON);
      await issueInvoice(tx, await paid(tx, id, { minutes: 1 }), NOON);
      const back = await givenBack(tx, payment, STARTER);
      await issueCreditNote(tx, back.id, later(DAY_MINUTES));
      await tx`update public.invoices set printed_at = ${NOON} where payment_id = ${payment}`;
      await paid(tx, id, { applied: false, minutes: -30 * DAY_MINUTES });
      const november = { month: '2067-11', invoices: 0, credit_notes: 0, unprinted: 0 };
      expect(await listed(tx, by)).toEqual([
        { month: MONTH, invoices: 2, credit_notes: 1, unprinted: 2, made_at: null, bytes: null },
        { ...november, made_at: null, bytes: null },
      ]);
      await saveBooks(tx, { month: '2067-11', bytes: 1_204 }, NOON);
      expect((await listed(tx, by))[1]).toEqual({ ...november, made_at: NOON, bytes: '1204' });

      const refused = await refusal(asUser(tx, owner, (as) => as`select * from public.admin_books()`));
      expect(refused.hint).toBe('not_founder');
    }));

  it('stays whole when a workspace is deleted', () =>
    inTest(async (tx) => {
      const { id } = await customer(tx);
      const by = await founder(tx);
      await issueInvoice(tx, await paid(tx, id), NOON);
      await tx`delete from public.workspaces where id = ${id}`;
      expect(await listed(tx, by)).toMatchObject([{ month: MONTH, invoices: 1 }]);
      expect(await bookedDocuments(tx, MONTH)).toMatchObject([{ buyer_name: 'Northlight Digital LLP' }]);
      expect(await bookedMoney(tx, MONTH)).toMatchObject([{ amount_minor: STARTER }]);
    }));
});
