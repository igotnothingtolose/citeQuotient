import { startOfDay } from '@cq/billing';
import { asUser, DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { billingNoticesJob } from '../src/billing/billing';
import { noteNoticeEvent } from '../src/billing/notices';
import { MINUTE_MS, start } from './billing-support';

/*
 * What an Owner hears by email about their plan (step 15 sections 4.5 to 4.8; F8-11 to F8-14, SP-33), from the
 * database to the mail service. Each story begins on 21 Nov 2020, years before anything else in the database,
 * so the worker finds no other workspace that something is due for.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const CLOCK = new Date('2020-11-21T06:00:00Z');
const begin = (tx: Tx, country = 'IN') => start(tx, { country, clock: CLOCK });

describe('a renewal that a link pays (F8-12)', () => {
  it('is asked for a week ahead, with a reminder 3 days before', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, inbox, emails, pay, openPage, subscribed } = await begin(tx);
      await subscribed('growth');
      expect(await inbox('2020-12-20')).toEqual([
        '12-14: Your renewal on 21 Dec: ₹29,498.82 to pay',
        '12-18: Reminder: your renewal on 21 Dec is not paid yet',
      ]);
      const page = (await openPage())!;
      const [asked, reminder] = emails;
      const [notice] = await tx<{ id: string }[]>`
        select id from public.billing_notices where workspace_id = ${workspaceId} and kind = 'renewal'`;
      expect(asked).toMatchObject({
        to: owner.email,
        mailbox: 'billing',
        replyTo: 'billing@example.com',
        key: `billing-notice/${notice!.id}`,
        tags: { delivery: notice!.id },
      });
      const billing = `https://app.example.com/w/${workspaceId}/billing`;
      for (const email of [asked!, reminder!]) {
        expect(email.text).toContain(`Pay ₹29,498.82: ${page.url}`);
        expect(email.text).toContain(`Your plan and your invoices are on the billing page: ${billing}`);
      }

      await pay(page);
      expect(await inbox('2021-01-13')).toEqual([]);
    });
  });

  it('is not reminded of once it is paid, even when the reminder waited for the morning', async () => {
    await inTest(async (tx) => {
      const { workspaceId, inbox, emails, notices, work, at, later, pay, openPage, subscribed } =
        await begin(tx);
      await subscribed('growth');
      await inbox('2020-12-17');
      expect(emails).toHaveLength(1);
      const waiting = async () => [
        ...(await tx`
          select kind, state, due_at from public.billing_notices
          where workspace_id = ${workspaceId} and state = 'due'`),
      ];
      at(new Date(startOfDay('2020-12-18').getTime() + 5 * MINUTE_MS));
      await work();
      await notices();
      // Nobody is woken at five past midnight.
      expect(await waiting()).toEqual([
        { kind: 'reminder', state: 'due', due_at: new Date('2020-12-18T03:30:00Z') },
      ]);
      await pay((await openPage())!);
      await later(10 * MINUTE_MS);
      at(new Date('2020-12-18T03:31:00Z'));
      await notices();
      expect(emails).toHaveLength(1);
      expect(await waiting()).toEqual([]);
    });
  });
});

describe('a renewal that was not paid (F8-14, SP-33)', () => {
  it('is told of on days 1, 3 and 7, then of the pause, and a week before the data goes', async () => {
    await inTest(async (tx) => {
      const { workspaceId, provider, inbox, emails, openPage, subscribed } = await begin(tx);
      const { mandate_id: mandate } = await subscribed();
      expect(await inbox('2020-12-20')).toEqual([]);
      provider.fail(mandate!);
      expect(await inbox('2020-12-24')).toEqual([
        '12-22: Your renewal of 21 Dec was not paid',
        '12-24: Your renewal of 21 Dec is still not paid',
      ]);
      expect(emails[0]!.text).toContain('Your bank is asked again each day until 24 Dec');
      expect(emails[0]!.text).toContain(`Pay the renewal: https://app.example.com/w/${workspaceId}/billing`);
      // Razorpay gives up, so a page stands ready.
      provider.fail(mandate!, 'halted');
      expect(await inbox('2020-12-28')).toEqual([
        '12-28: Tracking pauses on 29 Dec: your renewal is not paid',
      ]);
      expect(emails[2]!.text).toContain(`Pay ₹11,798.82: ${(await openPage())!.url}`);
      expect(await inbox('2021-01-27')).toEqual([
        '12-29: Tracking is paused: your renewal was not paid',
        '01-21: On 28 Jan 2021 your data is deleted',
      ]);
      expect(emails[3]!.text).toContain('The data is kept until 28 Jan 2021.');
    });
  });

  it('sends one email, not three, after our worker was away', async () => {
    await inTest(async (tx) => {
      const { provider, inbox, until, subscribed } = await begin(tx);
      const { mandate_id: mandate } = await subscribed();
      await until('2020-12-20');
      provider.fail(mandate!);
      // The plan falls behind on time, and nothing goes out for a week.
      await until('2020-12-27');
      expect(await inbox('2020-12-28')).toEqual([
        '12-28: Tracking pauses on 29 Dec: your renewal is not paid',
      ]);
    });
  });
});

describe('a plan that ends or changes', () => {
  it('that was cancelled is told of when it is over, and a week before its data goes (F8-13)', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, inbox, subscribed } = await begin(tx);
      await subscribed();
      await asUser(tx, owner, (as) => as`select public.cancel_subscription(${workspaceId}, null)`);
      expect(await inbox('2021-01-19')).toEqual([
        '12-21: Your Agency Starter plan has ended',
        '01-13: On 20 Jan 2021 your data is deleted',
      ]);
    });
  });

  it('gives 30 days’ notice of the end of a founding price, and then asks for the new one (F8-11)', async () => {
    await inTest(async (tx) => {
      const { inbox, emails, subscribed } = await begin(tx);
      await subscribed('starter', 'month', { founding: true });
      await tx`update public.subscriptions set founding_until = '2020-12-21' where founding`;
      expect(await inbox('2020-12-20')).toEqual([
        '11-22: Your founding price ends on 21 Dec 2020',
        '12-18: Your renewal on 21 Dec: ₹11,798.82 to pay',
      ]);
      expect(emails[0]!.text).toContain(
        'From 21 Dec 2020 the plan costs ₹9,999.00 a month + 18% GST = ₹11,798.82.',
      );
    });
  });

  it('says a week ahead that a workspace goes which its Owner deletes, and nothing of its plan', async () => {
    await inTest(async (tx) => {
      const { workspaceId, inbox, emails, subscribed } = await begin(tx);
      await subscribed('growth');
      await inbox('2020-12-10');
      await tx`
        update public.workspaces
        set status = 'deletion_scheduled', deletion_requested_at = '2020-12-10T10:00:00Z',
            deletion_scheduled_for = '2021-01-09T10:00:00Z'
        where id = ${workspaceId}`;
      expect(await inbox('2021-01-08')).toEqual(['01-02: On 9 Jan 2021 Northlight Digital is deleted']);
      expect(emails[0]!.text).toContain(
        `Open the settings: https://app.example.com/w/${workspaceId}/settings`,
      );
    });
  });
});

describe('the mail service', () => {
  it('that is away is asked again, and the Owner gets the email once', async () => {
    await inTest(async (tx) => {
      const { inbox, emails, notices, at, post, subscribed } = await begin(tx);
      await subscribed('growth');
      await inbox('2020-12-13');
      post.answer = { ok: false, reason: 'later', status: 503, code: null, waitMs: null };
      await expect(inbox('2020-12-14')).rejects.toThrow('did not take an email about a plan (HTTP 503)');
      expect(emails).toEqual([]);
      post.answer = { ok: true, id: 'email_1' };
      // Another worker may still be at it for ten minutes.
      at(new Date('2020-12-14T04:41:00Z'));
      expect(await notices()).toEqual({ sent: 1 });
      expect(await notices()).toEqual({ sent: 0 });
      expect(emails.map(({ subject }) => subject)).toEqual(['Your renewal on 21 Dec: ₹29,498.82 to pay']);
    });
  });

  it('that refuses the address is for the founders, and the last word is tried again each week', async () => {
    await inTest(async (tx) => {
      const { workspaceId, inbox, post, told, subscribed } = await begin(tx);
      await subscribed('growth');
      await inbox('2020-12-30');
      post.answer = { ok: false, reason: 'refused', status: 422, code: 'validation_error', waitMs: null };
      expect(await inbox('2021-01-27')).toEqual([]);
      expect(
        await tx`select state, failure from public.billing_notices
                 where workspace_id = ${workspaceId} and kind = 'closing'`,
      ).toMatchObject([
        { state: 'failed', failure: 'The mail service refused it (HTTP 422, validation_error).' },
      ]);
      expect(told).toEqual([
        {
          subject: `notice ${workspaceId}`,
          message: `An email about its plan did not reach the Owner of workspace ${workspaceId}, whose data is not deleted before one does`,
        },
      ]);
      post.answer = { ok: true, id: 'email_1' };
      // A week's notice from the day it is told.
      expect(await inbox('2021-02-10')).toEqual(['01-28: On 4 Feb 2021 your data is deleted']);
    });
  });

  it('that gives an email back says so of ours too', async () => {
    await inTest(async (tx) => {
      const { deps, workspaceId, inbox, told, subscribed } = await begin(tx);
      await subscribed('growth');
      await inbox('2020-12-14');
      const [notice] = await tx<{ id: string }[]>`
        select id from public.billing_notices where workspace_id = ${workspaceId} and state = 'sent'`;
      const event = { delivery: notice!.id, at: '2020-12-14T05:00:00Z', detail: '550 No such user' };
      expect(await noteNoticeEvent(deps, { ...event, kind: 'delivered', detail: null })).toEqual({
        outcome: 'nothing',
      });
      expect(await noteNoticeEvent(deps, { ...event, kind: 'bounced' })).toEqual({ outcome: 'lost' });
      expect(await noteNoticeEvent(deps, { ...event, kind: 'bounced' })).toEqual({ outcome: 'nothing' });
      expect(await noteNoticeEvent(deps, { ...event, kind: 'bounced', delivery: workspaceId })).toEqual({
        outcome: 'nothing',
      });
      expect(
        await tx`select state, sent_at, failure from public.billing_notices where id = ${notice!.id}`,
      ).toEqual([{ state: 'failed', sent_at: null, failure: '550 No such user' }]);
      expect(told.map(({ subject }) => subject)).toEqual([`notice ${workspaceId}`]);
    });
  });

  it('that this deployment does not have leaves nothing behind', async () => {
    await inTest(async (tx) => {
      const { deps, workspaceId, until, subscribed } = await begin(tx);
      await subscribed('growth');
      await until('2020-12-20');
      expect(await billingNoticesJob({ ...deps, mail: null })()).toEqual({ sent: 0 });
      expect(await tx`select id from public.billing_notices where workspace_id = ${workspaceId}`).toEqual([]);
    });
  });
});
