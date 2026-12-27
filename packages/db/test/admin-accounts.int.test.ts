import { dayOf } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asUser,
  billWorkspace,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  openPayments,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// How each workspace pays, as the founders see and set it on /admin (step 15 section 4.10; F8-17, gap G9),
// checked in SQL as the Data API runs it. Every test is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const GSTIN = '27AAKFN4821M1ZV';

/** A founder, and an Owner in India whose workspace could pay now. */
async function people(tx: Tx, plan: string | null = 'trial') {
  const founder = await createUser(tx, 'founder');
  await tx`insert into public.platform_admins (user_id) values (${founder.id})`;
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', plan);
  await openPayments(tx, id);
  return { founder, owner, id };
}

const account = (tx: Tx, user: TestUser, id: string) =>
  asUser(
    tx,
    user,
    (as) => as`
      select billing_country, legal_name, gstin, gstin_status, currency, usual_currency, priced
      from public.admin_billing_accounts() where workspace_id = ${id}`,
  ).then(([row]) => ({ ...row }));

const lastEntry = (tx: Tx, id: string) =>
  tx`
    select actor_id, action, details from public.audit_log
    where workspace_id = ${id} order by id desc limit 1`.then(([row]) => ({ ...row }));

describe('a GSTIN that one of us looks up (gap G9)', () => {
  const mark = (tx: Tx, user: TestUser, id: string, status: string, gstin = GSTIN) =>
    asUser(tx, user, (as) => as`select public.admin_set_gstin_status(${id}, ${gstin}, ${status})`);

  it('is listed until somebody has, and says from then on what the portal lists', async () => {
    await inTest(async (tx) => {
      const { founder, id } = await people(tx);
      await tx`
        update public.billing_details set gstin = ${GSTIN}, gstin_status = 'unchecked' where workspace_id = ${id}`;
      const [first] = await asUser(
        tx,
        founder,
        (as) => as`select gstin_status from public.admin_billing_accounts() limit 1`,
      );
      expect(first).toMatchObject({ gstin_status: 'unchecked' });
      expect(await account(tx, founder, id)).toMatchObject({ gstin: GSTIN, gstin_status: 'unchecked' });

      await mark(tx, founder, id, 'inactive');
      expect(await account(tx, founder, id)).toMatchObject({ gstin: GSTIN, gstin_status: 'inactive' });
      const entry = {
        actor_id: founder.id,
        action: 'billing_details.gstin_checked',
        details: { status: 'inactive' },
      };
      expect(await lastEntry(tx, id)).toEqual(entry);

      // Saying the same again is no news.
      const before = await tx`select count(*)::int as n from public.audit_log where workspace_id = ${id}`;
      await mark(tx, founder, id, 'inactive');
      expect(await tx`select count(*)::int as n from public.audit_log where workspace_id = ${id}`).toEqual(
        before,
      );
    });
  });

  it('is not marked for a number that its Owner has replaced, nor by anybody else', async () => {
    await inTest(async (tx) => {
      const { founder, owner, id } = await people(tx);
      await tx`
        update public.billing_details set gstin = ${GSTIN}, gstin_status = 'unchecked' where workspace_id = ${id}`;
      expect((await refusal(mark(tx, founder, id, 'active', '27AAAAA0000A1Z5'))).hint).toBe('gstin_changed');
      expect((await refusal(mark(tx, owner, id, 'active'))).hint).toBe('not_founder');
      expect(await account(tx, founder, id)).toMatchObject({ gstin_status: 'unchecked' });
    });
  });
});

describe('an exception from the currency of the billing country (section 4.10)', () => {
  const set = (tx: Tx, user: TestUser, id: string, currency: string) =>
    asUser(tx, user, (as) => as`select public.admin_set_currency(${id}, ${currency})`);

  it('holds until it is taken back, also when the plan changes', async () => {
    await inTest(async (tx) => {
      const { founder, id } = await people(tx);
      expect(await account(tx, founder, id)).toMatchObject({
        billing_country: 'IN',
        currency: 'INR',
        usual_currency: 'INR',
        priced: false,
      });
      await set(tx, founder, id, 'USD');
      const exception = { currency: 'USD', usual_currency: 'INR', priced: false };
      expect(await account(tx, founder, id)).toMatchObject(exception);
      expect(await lastEntry(tx, id)).toEqual({
        actor_id: founder.id,
        action: 'subscription.currency_set',
        details: { currency: 'USD' },
      });
      await asUser(tx, founder, (as) => as`select public.admin_set_plan(${id}, 'pilot')`);
      expect(await account(tx, founder, id)).toMatchObject(exception);
      await set(tx, founder, id, 'INR');
      expect(await account(tx, founder, id)).toMatchObject({ currency: 'INR' });
    });
  });

  it('leaves no payment page in the old currency', async () => {
    await inTest(async (tx) => {
      const { founder, owner, id } = await people(tx);
      const ask = () =>
        asUser(
          tx,
          owner,
          (as) =>
            as<
              { id: string }[]
            >`select public.request_checkout(${id}, 'subscribe', 'starter', 'month') as id`,
        ).then(([row]) => row!.id);
      const page = (checkout: string) =>
        tx`
          select currency, state, expires_at <= now() as over from public.checkouts where id = ${checkout}`.then(
          ([row]) => ({ ...row }),
        );

      const asked = await ask();
      await set(tx, founder, id, 'USD');
      expect(await page(asked)).toMatchObject({ currency: 'INR', state: 'cancelled' });

      const open = await ask();
      await tx`
        update public.checkouts
        set state = 'open', price_minor = 11900, collection = 'auto', period_start = now(),
            period_end = now() + interval '1 month', anchor_day = 1, description = 'Agency Starter',
            provider = 'razorpay', mandate_id = ${`sub_${open}`}, url = 'https://rzp.example/i/1',
            opened_at = now(), expires_at = now() + interval '2 hours'
        where id = ${open}`;
      expect(await ask()).toBe(open);
      await set(tx, founder, id, 'INR');
      // The provider still has it, so the worker closes it there; whoever asks again gets a new one.
      expect(await page(open)).toEqual({ currency: 'USD', state: 'open', over: true });
      expect(await page(await ask())).toMatchObject({ currency: 'INR', state: 'requested' });
    });
  });

  it('is not made once there is a price, without a plan, or in a currency without prices', async () => {
    await inTest(async (tx) => {
      const { founder, owner, id } = await people(tx);
      const hint = async (...asked: [TestUser, string, string]) => (await refusal(set(tx, ...asked))).hint;
      expect(await hint(owner, id, 'USD')).toBe('not_founder');
      expect(await hint(founder, id, 'GBP')).toBe('currency_unpriced');
      expect(await hint(founder, crypto.randomUUID(), 'USD')).toBe('workspace_not_found');
      const bare = await createWorkspace(tx, await createUser(tx, 'other'), 'agency', 'Bare', null);
      expect(await hint(founder, bare.id, 'USD')).toBe('currency_without_plan');

      await billWorkspace(tx, id, {
        plan: 'starter',
        currency: 'INR',
        interval: 'month',
        priceMinor: 999_900,
        from: dayOf(new Date()),
      });
      expect(await hint(founder, id, 'USD')).toBe('currency_in_use');
      expect(await account(tx, founder, id)).toMatchObject({ currency: 'INR', priced: true });
    });
  });
});
