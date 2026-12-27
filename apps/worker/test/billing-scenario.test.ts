import { describe, expect, it } from 'vitest';
import { scenarioProgress } from '../src/smoke/billing';
import type { Bill, PageNow, PlanNow, ScenarioState } from '../src/smoke/billing-state';

const PLAN: PlanNow = {
  name: 'Agency Starter',
  status: 'active',
  founding: true,
  founding_until: '2028-12-27',
  started: '2026-12-27',
  start: '2026-12-27',
  end: '2027-01-27',
  paid_until: '2027-01-27',
  ending: false,
  overdue: null,
  closes: null,
  mandate: 'sub_1',
};
const PAGE: PageNow = { kind: 'renewal', state: 'open', total: 1_769_882, currency: 'INR', problem: null };
const state = (over: Partial<ScenarioState> = {}): ScenarioState => ({
  workspace: { founding_place: 1 },
  plan: PLAN,
  bills: [],
  page: null,
  mandates: { live: 1, ending: 0 },
  emails: {},
  email_failure: null,
  did: {},
  copy: null,
  messages: { came: 0, left: 0 },
  ...over,
});
const says = (over: Partial<ScenarioState>) => scenarioProgress(state(over));

describe('a line of progress of `pnpm billing:scenario`', () => {
  it('says how the plan stands', () => {
    expect(says({ plan: null })).toBe('On its trial.');
    expect(says({})).toBe('Agency Starter, renews on 27 Jan 2027, paid until 26 Jan 2027.');
    expect(says({ plan: { ...PLAN, ending: true } })).toBe(
      'Agency Starter, ends on 27 Jan 2027, paid until 26 Jan 2027.',
    );
    expect(says({ plan: { ...PLAN, status: 'past_due', paid_until: PLAN.start } })).toBe(
      'Agency Starter, the renewal of 27 Dec 2026 not paid yet.',
    );
    expect(says({ plan: { ...PLAN, status: 'paused', closes: '2027-02-03' } })).toBe(
      'Agency Starter is paused, its data kept until 3 Feb 2027.',
    );
    expect(says({ plan: { ...PLAN, status: 'cancelled', closes: '2027-02-26' } })).toBe(
      'Agency Starter has ended, its data kept until 26 Feb 2027.',
    );
    expect(says({ workspace: null, plan: null })).toBe('The workspace is deleted.');
  });

  it('says what is on its way, and what went wrong', () => {
    const onTrial = (over: Partial<ScenarioState>) => says({ plan: null, ...over });
    expect(onTrial({ page: { ...PAGE, state: 'requested', total: null } })).toBe(
      'On its trial. Razorpay’s page is being opened.',
    );
    expect(onTrial({ page: PAGE })).toBe('On its trial. Razorpay’s page is open, ₹17,698.82 to pay.');
    expect(
      onTrial({ page: { ...PAGE, state: 'failed', problem: 'the worker has no keys for Razorpay' } }),
    ).toBe('On its trial. The last page did not work: the worker has no keys for Razorpay.');
    expect(onTrial({ page: { ...PAGE, state: 'done' } })).toBe('On its trial.');
    const bill = { printed: false } as Bill;
    expect(onTrial({ bills: [bill, { ...bill, printed: true }], mandates: { live: 0, ending: 1 } })).toBe(
      'On its trial. 1 invoice being made. The old mandate is being stopped.',
    );
    expect(
      onTrial({
        emails: { renewal: 2, reminder: 1 },
        email_failure: 'The mail service refused it (validation_error).',
      }),
    ).toBe(
      'On its trial. 3 emails sent. An email did not go: The mail service refused it (validation_error).',
    );
  });
});
