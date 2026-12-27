import { monthlyBooksObjectKey } from '@cq/adapters';
import { asUser, createUser, DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { HOUR_MS, MINUTE_MS, start } from './billing-support';
import { filesIn } from './unzip';

/*
 * The books of a month for our accountant (step 15 section 4.3; F8-15), from what customers paid to the file in
 * our storage. In a financial year far ahead, where no other test counts its documents. What each line says is
 * told in `billing-register.test.ts`, and which months are ready in `packages/db`.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const CLOCK = new Date('2075-11-21T06:00:00Z');
/** 03:00 in India on 1 December, when the ledger is compared with Razorpay's, and half an hour later. */
const COMPARED = new Date('2075-11-30T21:30:00Z');
const NIGHT = new Date(COMPARED.getTime() + 30 * MINUTE_MS);
const KEY = monthlyBooksObjectKey('2075-11');
const DAY_MS = 24 * HOUR_MS;

/** An agency that paid for Agency Starter on 21 November, and got ₹1,180 of it back four days later. */
async function november(tx: Tx) {
  // What another suite may have left in the database has its books already.
  await tx`insert into public.monthly_books (month, bytes, made_at)
           select m.month, 1, now() from private.book_months() m on conflict (month) do nothing`;
  const story = await start(tx, { clock: CLOCK });
  await story.subscribed();
  await story.papers();
  const founder = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
  story.at(new Date(CLOCK.getTime() + 4 * DAY_MS));
  await asUser(
    tx,
    founder,
    (as) => as`
      select public.admin_refund_payment(p.id, 118000, 'Tracking was down', false)
      from public.admin_payments() p where p.workspace_id = ${story.workspaceId}`,
  );
  await story.look();
  await story.papers();
  /** What is in the file, without the byte order marks. */
  const open = async () => {
    const file = story.files.get(KEY);
    expect(file?.contentType).toBe('application/zip');
    const files = await filesIn(file!.body);
    return new Map([...files].map(([name, text]) => [name, text.replace(/^\uFEFF/, '')]));
  };
  const lines = (text: string | undefined) => (text ?? '').trimEnd().split('\r\n').slice(1);
  return { ...story, open, lines };
}

describe('the books of a month (F8-15)', () => {
  it('are made in the night after it, once: the registers, the money and every PDF', async () => {
    await inTest(async (tx) => {
      const { at, books, reconcile, files, open, lines, payments, told } = await november(tx);
      expect(await books()).toEqual({ made: 0 });
      // December has begun, and Razorpay has not been asked yet what else came in on the last day.
      at(NIGHT);
      expect(await books()).toEqual({ made: 0 });
      at(COMPARED);
      await reconcile();
      at(NIGHT);
      expect(await books()).toEqual({ made: 1 });

      const month = await open();
      expect([...month.keys()]).toEqual([
        'README.txt',
        'invoices.csv',
        'credit-notes.csv',
        'money.csv',
        'pdf/Invoice INV-2075-76-0001.pdf',
        'pdf/Credit note CN-2075-76-0001.pdf',
      ]);
      expect(month.get('README.txt')).toContain(
        'CiteQuotient: the books of November 2075\r\nMade on 1 Dec 2075',
      );
      const [{ id: payment } = { id: '' }] = await payments();
      expect(lines(month.get('invoices.csv'))).toEqual([
        `INV/2075-76/0001,2075-11-21,B2C,Northlight Digital LLP,,India,Maharashtra (27),,998314,"Agency Starter, 21 Nov – 20 Dec 2075",INR,9999,18,0,0,1799.82,11798.82,2075-11-21,Visa card ending 4366,${payment},pdf/Invoice INV-2075-76-0001.pdf`,
      ]);
      expect(lines(month.get('credit-notes.csv'))).toEqual([
        expect.stringMatching(
          /^CN\/2075-76\/0001,2075-11-25,INV\/2075-76\/0001,2075-11-21,B2C,.*,1000,18,0,0,180,1180,Tracking was down,2075-11-25,rfnd_\w+,pdf\/Credit note CN-2075-76-0001\.pdf$/,
        ),
      ]);
      const [paid, back, ...more] = lines(month.get('money.csv'));
      expect(paid).toMatch(
        new RegExp(`^2075-11-21,Payment,${payment},.*,INV/2075-76/0001,.*,INR,11798.82,INR,`),
      );
      expect(back).toMatch(/^2075-11-25,Refund,rfnd_\w+,.*,CN\/2075-76\/0001,.*,INR,-1180,,,,$/);
      expect(more).toEqual([]);
      // Each PDF is the one that its customer has.
      expect(month.get('pdf/Invoice INV-2075-76-0001.pdf')).toMatch(/^%PDF-/);
      const [saved] =
        await tx`select bytes::int as bytes, made_at from public.monthly_books where month = '2075-11'`;
      expect(saved).toEqual({ bytes: files.get(KEY)!.body.byteLength, made_at: NIGHT });

      expect(await books()).toEqual({ made: 0 });
      expect(told).toEqual([]);
    });
  });

  it('wait for a PDF, and are tried again when one is lost, which we are told once', async () => {
    await inTest(async (tx) => {
      const { at, books, reconcile, files, papers, told } = await november(tx);
      at(COMPARED);
      await reconcile();
      at(NIGHT);
      await tx`update public.credit_notes set printed_at = null, print_attempts = 0 where financial_year = '2075-76'`;
      expect(await books()).toEqual({ made: 0 });
      await papers();

      const [key, pdf] = [...files].find(([name]) => name.startsWith('invoices/'))!;
      files.delete(key);
      await expect(books()).rejects.toThrow('the PDF of INV/2075-76/0001 is not in our storage');
      await expect(books()).rejects.toThrow('is not in our storage');
      expect(files.has(KEY)).toBe(false);
      expect(told.map(({ message }) => message)).toEqual([
        'The books of November 2075 could not be made for the accountant; it is tried again every night',
      ]);

      files.set(key, pdf);
      at(new Date(NIGHT.getTime() + DAY_MS));
      expect(await books()).toEqual({ made: 1 });
      expect(files.has(KEY)).toBe(true);
    });
  });
});
