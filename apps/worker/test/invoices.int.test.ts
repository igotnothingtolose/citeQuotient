import { DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { billingPapersJob } from '../src/billing/billing';
import { MINUTE_MS, start } from './billing-support';

/*
 * The invoice of what an Owner paid, and its PDF (step 15 section 4.3; F8-09, F8-10, F8-15), with the real
 * database and a payment provider and a PDF service in memory. The clock stands in a financial year of its
 * own, where nobody else counts. Every test runs in a transaction that is rolled back.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const CLOCK = new Date('2071-11-21T06:00:00Z');

const invoices = async (tx: Tx, workspaceId: string) => [
  ...(await tx<{ id: string; number: string; total: number; treatment: string; printed: boolean }[]>`
    select id, number, total_minor::float8 as total, tax_treatment as treatment, printed_at is not null as printed
    from public.invoices where workspace_id = ${workspaceId} order by sequence`),
];

describe('the invoice of a payment', () => {
  it('is written and printed seconds after it, once', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, papers, files, printed } = await start(tx, { clock: CLOCK });
      expect(await papers()).toEqual({ issued: 0, printed: 0 });
      await pay(await ask('subscribe', 'starter', 'month'));
      expect(await papers()).toEqual({ issued: 1, printed: 1 });
      const [invoice, ...others] = await invoices(tx, workspaceId);
      expect(others).toEqual([]);
      expect(invoice).toMatchObject({
        number: 'INV/2071-72/0001',
        total: 1_179_882,
        treatment: 'igst',
        printed: true,
      });
      // The PDF service opens the page by a token, and the PDF is kept under the invoice's own id.
      expect(printed).toEqual([expect.stringMatching(/^\/i\/[A-Za-z0-9_-]{43}$/)]);
      const file = files.get(`invoices/${invoice!.id}.pdf`);
      expect(file?.contentType).toBe('application/pdf');
      expect(new TextDecoder().decode(file?.body)).toBe(`%PDF-${printed[0]}`);
      expect(await papers()).toEqual({ issued: 0, printed: 0 });
    });
  });

  it('has the next number for the upgrade that follows it', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, papers, at } = await start(tx, { clock: CLOCK });
      await pay(await ask('subscribe', 'starter', 'month'));
      await papers();
      at(new Date('2071-12-08T06:00:00Z'));
      await pay(await ask('upgrade', 'growth', 'month'));
      expect(await papers()).toEqual({ issued: 1, printed: 1 });
      expect((await invoices(tx, workspaceId)).map(({ number, total }) => [number, total])).toEqual([
        ['INV/2071-72/0001', 1_179_882],
        // 12 of 30 days of the difference, ₹6,000, and 18% IGST.
        ['INV/2071-72/0002', 708_000],
      ]);
    });
  });

  it('is an export in dollars for a customer abroad, once our Letter of Undertaking is entered (F8-10)', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, papers, told } = await start(tx, { country: 'GB', clock: CLOCK });
      await tx`delete from public.seller_luts where financial_year = '2071-72'`;
      await pay(await ask('subscribe', 'starter', 'month'));
      told.length = 0;
      expect(await papers()).toEqual({ issued: 0, printed: 0 });
      expect(await papers()).toEqual({ issued: 0, printed: 0 });
      // We hear of it once, however often it is looked at.
      expect(told).toEqual([
        {
          subject: 'invoice lut',
          message: expect.stringContaining('this financial year’s Letter of Undertaking') as unknown,
        },
      ]);
      await tx`insert into public.seller_luts (financial_year, arn) values ('2071-72', 'AD0900000000000')`;
      expect(await papers()).toEqual({ issued: 1, printed: 1 });
      expect(await invoices(tx, workspaceId)).toMatchObject([
        { number: 'INV/2071-72/0001', total: 11_900, treatment: 'export_lut' },
      ]);
    });
  });
});

describe('a PDF service that fails', () => {
  it('leaves the invoice as it is; it is printed again after two minutes, and we hear of the third time', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, papers, printer, printed, told, at, files } = await start(tx, {
        clock: CLOCK,
      });
      await pay(await ask('subscribe', 'starter', 'month'));
      const works = printer.print;
      printer.print = () => Promise.reject(new Error('the PDF service answered HTTP 503'));
      const look = (minutes: number) => {
        at(new Date(CLOCK.getTime() + (10 + minutes) * MINUTE_MS));
        return papers();
      };
      for (const minutes of [0, 2, 4]) await expect(look(minutes)).rejects.toThrow('HTTP 503');
      expect(await look(5)).toEqual({ issued: 0, printed: 0 });
      expect(told).toEqual([
        {
          subject: 'print INV/2071-72/0001',
          message: expect.stringContaining('could not be printed 3 times') as unknown,
        },
      ]);
      expect(await invoices(tx, workspaceId)).toMatchObject([{ number: 'INV/2071-72/0001', printed: false }]);
      expect(files.size).toBe(0);

      printer.print = works;
      expect(await look(63)).toEqual({ issued: 0, printed: 0 });
      expect(await look(64)).toEqual({ issued: 0, printed: 1 });
      // Each print had an address of its own.
      expect(new Set(printed).size).toBe(4);
      expect(await invoices(tx, workspaceId)).toMatchObject([{ printed: true }]);
    });
  });

  it('is none of the invoice’s business where there is no such service', async () => {
    await inTest(async (tx) => {
      const { workspaceId, ask, pay, deps } = await start(tx, { clock: CLOCK });
      await pay(await ask('subscribe', 'starter', 'month'));
      expect(await billingPapersJob({ ...deps, print: null })()).toEqual({ issued: 1, printed: 0 });
      expect(await invoices(tx, workspaceId)).toMatchObject([{ number: 'INV/2071-72/0001', printed: false }]);
    });
  });
});
