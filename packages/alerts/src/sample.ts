import type { SwitchedRule } from '@cq/core';
import type { Finding } from './finding';

/**
 * F7's three samples (step 14 section 5), for the Alerts page's message preview: what an agency gets
 * before its own first alert. The tests hold them equal to what the rules make of the fixture.
 */
export const SAMPLE_CLIENT = 'Corvana CRM';

const found = { on: '2026-11-30', week: '2026-11-30', cadence: 'weekly' } as const;

export const SAMPLE_ALERTS: { readonly [R in SwitchedRule]: Finding<R> } = {
  sov_drop: {
    rule: 'sov_drop',
    key: 'sov_drop:ai_mode',
    facts: {
      ...found,
      engine: 'ai_mode',
      before: 0.18,
      now: 0.09,
      swing: 0.04,
      z_eff: 2.08,
      mentions: 18,
      of: 200,
      prompts: null,
      gained: { brand_id: 'sample', name: 'PipeLoop', prompts: 6 },
    },
  },
  new_rival: {
    rule: 'new_rival',
    key: 'new_rival:ledgerly',
    facts: {
      ...found,
      name: 'Ledgerly',
      answers: 16,
      valid: 294,
      prompts: 6,
      quiet_weeks: 4,
      part_of: null,
      link_id: 'sample',
    },
  },
  wrong_fact: {
    rule: 'wrong_fact',
    key: 'wrong_fact:chatgpt:price:499',
    facts: {
      ...found,
      engine: 'chatgpt',
      field: 'plan',
      claim: '₹499 a month',
      quote: 'Corvana’s Starter plan costs ₹499 a month.',
      runs: 3,
      of: 3,
      alike: true,
      prompts: 2,
      check_id: 'sample',
      about: 'Corvana',
      sheet: [{ id: 'sample', field: 'plan', value: 'Starter plan: ₹799 a month' }],
    },
  },
};
