import { describe, expect, it } from 'vitest';
import {
  choosePlan,
  currencyFor,
  dayList,
  fetchPlanUsage,
  fetchPlans,
  firstPage,
  planLabel,
  planNotice,
  planPrice,
  publicPlans,
  signupPlans,
  toPlanUsage,
  toWorkspaceUsage,
  trialPlan,
  usageLine,
} from '../../lib/workspaces/plans';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb } from './fake-db';
import { NO_PLAN, PLANS, usageRow, type UsageRow } from './plan-rows';

const NOW = new Date('2026-12-16T10:00:00Z');
const ids = (plans: ReadonlyArray<{ id: string }>) => plans.map((plan) => plan.id);
const byId = (id: string) => PLANS.find((plan) => plan.id === id)!;

describe('the plans a screen offers (step 07 sections 4.1 and 4.3)', () => {
  it('offers an agency Starter and Growth next to the trial, and a brand Free and Brand', () => {
    expect(ids(signupPlans(PLANS, 'agency'))).toEqual(['starter', 'growth']);
    expect(ids(signupPlans(PLANS, 'brand'))).toEqual(['free', 'brand']);
    // A Free plan that is closed to sign-up is not offered.
    const freeClosed = PLANS.map((plan) => (plan.id === 'free' ? { ...plan, self_serve: false } : plan));
    expect(ids(signupPlans(freeClosed, 'brand'))).toEqual(['brand']);
    expect(trialPlan(PLANS)?.id).toBe('trial');
    expect(trialPlan(PLANS.filter((plan) => plan.kind !== 'trial'))).toBeUndefined();
  });

  it('starts the trial and the Free plan with an audit, and a plan that tracks with guided setup', () => {
    expect(firstPage(byId('trial'))).toBe('/audits/new');
    expect(firstPage(byId('free'))).toBe('/audits/new');
    expect(firstPage(byId('brand'))).toBe('/projects/new');
    expect(firstPage(byId('starter'))).toBe('/projects/new');
    expect(firstPage({ ...byId('free'), audits_limit: 0 })).toBe('');
  });

  it('lists the public plans on /pricing, the trial apart and the pilot never', () => {
    expect(ids(publicPlans(PLANS))).toEqual(['free', 'brand', 'starter', 'growth', 'scale']);
  });

  it('prices in rupees for India, pounds for the UK once they are set, dollars elsewhere', () => {
    expect(currencyFor('IN', PLANS)).toBe('INR');
    expect(currencyFor('US', PLANS)).toBe('USD');
    expect(currencyFor('GB', PLANS)).toBe('USD'); // no GBP prices yet (gap G3)
    const pounds = PLANS.map((plan) => (plan.id === 'brand' ? { ...plan, price_gbp_minor: 3_200 } : plan));
    expect(currencyFor('GB', pounds)).toBe('GBP');
    expect(currencyFor('DE', pounds)).toBe('USD');
  });

  it('shows a monthly price before tax, with GST on rupee prices', () => {
    expect(planPrice(byId('starter'), 'INR')).toEqual({
      amount: '₹9,999',
      per: ' a month',
      tax: '+ 18% GST',
    });
    expect(planPrice(byId('growth'), 'INR').amount).toBe('₹24,999');
    expect(planPrice(byId('starter'), 'USD')).toEqual({ amount: '$119', per: ' a month', tax: null });
    expect(planPrice(byId('free'), 'INR')).toEqual({ amount: 'Free', per: '', tax: null });
    expect(planPrice(byId('scale'), 'USD')).toEqual({ amount: 'Custom', per: '', tax: null });
    // Not priced in pounds yet: "Custom" rather than a guess.
    expect(planPrice(byId('brand'), 'GBP').amount).toBe('Custom');
  });
});

describe("a workspace's plan", () => {
  const trial = toWorkspaceUsage(usageRow('trial', '2026-12-10T10:00:00Z'));
  /** Agency Starter from 21 November, as India's days have it, standing some other way. */
  const starter = (standing: Partial<UsageRow> = {}) =>
    toWorkspaceUsage(usageRow('starter', '2026-11-20T18:30:00Z', standing));

  it('reads plan_usage with the person’s session, in camelCase', async () => {
    const db = fakeDb();
    db.onRpc('plan_usage', {
      data: [usageRow('starter', '2026-12-01T00:00:00Z', { projects_used: 4 })],
      error: null,
    });
    const usage = await fetchPlanUsage(db.client, 'w1');
    expect(db.rpcCalls).toEqual([{ name: 'plan_usage', args: { p_workspace_id: 'w1' } }]);
    expect(usage).toMatchObject({
      planId: 'starter',
      planName: 'Agency Starter',
      kind: 'paid',
      limits: { projects: 5, prompts: 100, daily_prompts: 0, audits: 10 },
      used: { projects: 4, prompts: 0, daily_prompts: 0, audits: 0 },
    });
    db.onRpc('plan_usage', { data: null, error: { hint: 'not_member', message: 'no' } });
    await expect(fetchPlanUsage(db.client, 'w1')).rejects.toThrow(/Could not read/);
  });

  it('reads the plans in their order', async () => {
    const db = fakeDb();
    db.on('plans', 'select', { data: PLANS, error: null });
    expect(ids(await fetchPlans(db.client))).toEqual(ids(PLANS));
    expect(db.queriesOn('plans')[0]!.filters).toEqual([['order', 'sort', undefined]]);
  });

  it('starts a plan through choose_plan, and says why it could not in words', async () => {
    const db = fakeDb();
    db.onRpc('choose_plan', { data: { id: 'w1', plan_id: 'trial' }, error: null });
    expect(await choosePlan(db.client, 'w1', 'trial')).toEqual({
      ok: true,
      workspace: { id: 'w1', plan_id: 'trial' },
    });
    expect(db.rpcCalls).toEqual([
      { name: 'choose_plan', args: { p_workspace_id: 'w1', p_plan_id: 'trial' } },
    ]);
    db.onRpc('choose_plan', { data: null, error: { hint: 'free_workspace_taken', message: 'taken' } });
    expect(await choosePlan(db.client, 'w1', 'trial')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.freeWorkspaceTaken,
    });
    db.onRpc('choose_plan', { data: null, error: { hint: 'payment_required', message: 'pay' } });
    expect(await choosePlan(db.client, 'w1', 'starter')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.paymentRequired,
    });
  });

  it('labels the plan under the workspace name, as the prototype does', () => {
    expect(planLabel(trial, NOW)).toBe('Trial · 8 days left');
    expect(planLabel(trial, new Date('2026-12-23T10:00:00Z'))).toBe('Trial · 1 day left');
    expect(planLabel({ ...trial, ended: true }, NOW)).toBe('Trial ended');
    expect(planLabel(toPlanUsage(usageRow('pilot', '2026-12-01T00:00:00Z')), NOW)).toBe(
      'Pilot · 15 days left',
    );
    expect(planLabel(toPlanUsage(usageRow('growth', '2026-12-01T00:00:00Z')), NOW)).toBe('Agency Growth');
    expect(planLabel(toPlanUsage(NO_PLAN), NOW)).toBe('No plan yet');
  });

  it('labels a paid plan with the last day of one that was cancelled, or what is wrong (F8-13, F8-14)', () => {
    expect(planLabel(starter(), NOW)).toBe('Agency Starter');
    expect(planLabel(starter({ cancels_at: '2026-12-20T18:30:00Z' }), NOW)).toBe(
      'Agency Starter · cancels 20 Dec',
    );
    expect(planLabel(starter({ status: 'past_due' }), NOW)).toBe('Agency Starter · payment overdue');
    expect(planLabel(starter({ status: 'paused' }), NOW)).toBe('Agency Starter · paused');
    expect(planLabel(starter({ status: 'cancelled' }), NOW)).toBe('Agency Starter · ended');
  });

  it('shows a trial’s days left, and tells only the Owner to choose a plan', () => {
    expect(planNotice(trial, NOW, true)).toEqual({
      tone: 'info',
      icon: 'clock',
      title: 'Trial: 8 days left.',
      text: 'One project, no card needed. Choose a plan any time to keep your data.',
      button: 'Choose a plan',
    });
    expect(planNotice(trial, NOW, false)).toMatchObject({ button: null });
  });

  it('says an ended trial or pilot pauses tracking and keeps the data (section 4.8)', () => {
    const ended = { ...trial, ended: true };
    expect(planNotice(ended, NOW, true)).toMatchObject({
      tone: 'warn',
      title: 'Your trial has ended.',
      text: 'Tracking is paused and your data is kept. Choose a plan to start again.',
      button: 'Choose a plan',
    });
    expect(planNotice(ended, NOW, false)).toMatchObject({
      text: 'Tracking is paused and your data is kept until the Owner chooses a plan.',
      button: null,
    });
    const pilot = toWorkspaceUsage(usageRow('pilot', '2026-11-01T00:00:00Z', { ended: true }));
    expect(planNotice(pilot, NOW, true)).toMatchObject({ title: 'Your pilot has ended.' });
  });

  it('asks the Owner of a workspace without a plan to choose one, and tells the others who does', () => {
    const none = toWorkspaceUsage(NO_PLAN);
    expect(planNotice(none, NOW, true)).toMatchObject({
      title: 'Choose a plan to start.',
      button: 'Choose a plan',
    });
    expect(planNotice(none, NOW, false)).toMatchObject({
      title: 'This workspace has no plan yet.',
      button: null,
    });
  });

  it('shows no banner on a plan that renews, or that was cancelled and still runs', () => {
    expect(planNotice(starter(), NOW, true)).toBeNull();
    expect(planNotice(starter({ cancels_at: '2026-12-20T18:30:00Z' }), NOW, true)).toBeNull();
    expect(planNotice(toWorkspaceUsage(usageRow('free', '2026-12-01T00:00:00Z')), NOW, true)).toBeNull();
  });

  it('says when a payment failed, what happens on which day, and what the Owner can do (F8-14)', () => {
    const late = { status: 'past_due', past_due_since: '2026-12-21T04:00:00Z' } as const;
    const charged = starter({ ...late, charged_again: true });
    const on = (day: string) => new Date(`${day}T06:00:00Z`);
    expect(planNotice(charged, on('2026-12-21'), true)).toEqual({
      tone: 'bad',
      icon: 'warn',
      title: 'Payment failed on 21 Dec.',
      text: 'Your bank is asked again each day until 24 Dec, and we email you on 22, 24 and 28 Dec. If it still isn’t paid, tracking pauses on 29 Dec; your data is kept for 30 days.',
      button: 'Update payment',
    });
    // Only what is still to come is announced.
    expect(planNotice(charged, on('2026-12-23'), true)).toMatchObject({
      text: expect.stringContaining('until 24 Dec, and we email you on 24 and 28 Dec.') as unknown,
    });
    // Nothing is charged by itself any more, or a link pays for it.
    const byHand = {
      title: 'The renewal of 21 Dec is not paid yet.',
      text: 'We email you on 28 Dec. If it still isn’t paid, tracking pauses on 29 Dec; your data is kept for 30 days.',
      button: 'Pay the renewal',
    };
    expect(planNotice(starter(late), on('2026-12-25'), true)).toMatchObject(byHand);
    expect(planNotice(charged, on('2026-12-25'), true)).toMatchObject(byHand);
    // The worker pauses it within the minute.
    expect(planNotice(starter(late), on('2026-12-29'), true)).toMatchObject({
      text: 'If it still isn’t paid, tracking pauses on 29 Dec; your data is kept for 30 days.',
    });
    expect(planNotice(charged, on('2026-12-22'), false)).toMatchObject({
      title: 'The last renewal is not paid yet.',
      text: 'If it stays that way, tracking pauses on 29 Dec. The Owner can pay it on Usage and billing.',
      button: null,
    });
  });

  it('says until when the data is kept once tracking has stopped (F8-13, F8-14)', () => {
    const closes = { closes_at: '2027-01-27T18:30:00Z' };
    expect(planNotice(starter({ status: 'paused', ...closes }), NOW, true)).toMatchObject({
      tone: 'warn',
      title: 'Tracking is paused.',
      text: 'The renewal of Agency Starter was not paid. Your data is kept until 28 Jan 2027; choose a plan to go on where you stopped.',
      button: 'Choose a plan',
    });
    expect(planNotice(starter({ status: 'cancelled', ...closes }), NOW, true)).toMatchObject({
      title: 'Agency Starter has ended.',
      text: 'Tracking has stopped. Your data is kept until 28 Jan 2027; choose a plan to go on where you stopped.',
    });
    expect(planNotice(starter({ status: 'cancelled', ...closes }), NOW, false)).toMatchObject({
      text: 'Tracking has stopped. Your data is kept until 28 Jan 2027, and tracking starts again once the Owner chooses a plan.',
      button: null,
    });
  });

  it('lists days with their month once, or twice where it changes', () => {
    expect(dayList(['2026-12-22', '2026-12-24', '2026-12-28'])).toBe('22, 24 and 28 Dec');
    expect(dayList(['2026-12-30', '2027-01-01', '2027-01-05'])).toBe('30 Dec, 1 and 5 Jan');
    expect(dayList(['2026-12-30'])).toBe('30 Dec');
  });

  it('counts usage against each limit for the billing page', () => {
    const usage = toPlanUsage(
      usageRow('starter', '2026-12-01T00:00:00Z', { projects_used: 4, prompts_used: 93, audits_used: 2 }),
    );
    expect(usageLine('projects', usage, true)).toBe('4 of 5 client projects');
    expect(usageLine('prompts', usage, true)).toBe('93 of 100 prompts');
    expect(usageLine('audits', usage, true)).toBe('2 of 10 audits');
    const scale = toPlanUsage(usageRow('scale', '2026-12-01T00:00:00Z', { prompts_used: 1_250 }));
    expect(usageLine('prompts', scale, true)).toBe('1,250 prompts, not limited');
    expect(
      usageLine(
        'projects',
        toPlanUsage(usageRow('brand', '2026-12-01T00:00:00Z', { projects_used: 1 })),
        false,
      ),
    ).toBe('1 of 1 project');
  });
});
