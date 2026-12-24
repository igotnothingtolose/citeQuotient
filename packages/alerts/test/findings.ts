import type { AlertCadence, Engine } from '@cq/core';
import type { Finding } from '../src';
import { WEEK } from './world';

/** Findings as the rules make them, for the tests of what is done with them. */

export interface When {
  readonly on?: string;
  readonly cadence?: AlertCadence;
}
const found = ({ on = WEEK, cadence = 'weekly' }: When) => ({ on, week: WEEK, cadence });

export const sovDrop = (
  over: Partial<Finding<'sov_drop'>['facts']> = {},
  engine: Engine | null = 'ai_mode',
): Finding<'sov_drop'> => ({
  rule: 'sov_drop',
  key: `sov_drop:${engine ?? 'all'}`,
  facts: {
    ...found(over),
    engine,
    before: 0.18,
    now: 0.09,
    swing: 0.04,
    z_eff: 2.08,
    mentions: 18,
    of: 200,
    prompts: null,
    gained: null,
    ...over,
  },
});

export const newRival = (over: Partial<Finding<'new_rival'>['facts']> = {}): Finding<'new_rival'> => {
  const name = over.name ?? 'Ledgerly';
  return {
    rule: 'new_rival',
    key: `new_rival:${name.toLowerCase()}`,
    facts: {
      ...found(over),
      name,
      answers: 16,
      valid: 294,
      prompts: 6,
      quiet_weeks: 4,
      part_of: null,
      link_id: null,
      ...over,
    },
  };
};

export const wrongFact = (
  over: Partial<Finding<'wrong_fact'>['facts']> = {},
  key = 'wrong_fact:chatgpt:price:499',
): Finding<'wrong_fact'> => ({
  rule: 'wrong_fact',
  key,
  facts: {
    ...found(over),
    engine: 'chatgpt',
    field: 'plan',
    claim: '₹499 a month',
    quote: 'Corvana’s Starter plan costs ₹499 a month.',
    runs: 3,
    of: 3,
    alike: true,
    prompts: 2,
    check_id: 'c1',
    about: 'Corvana',
    sheet: [{ id: 'f1', field: 'plan', value: 'Starter plan: ₹799 a month' }],
    ...over,
  },
});

export const engineChanged = (
  over: Partial<Finding<'engine_changed'>['facts']> = {},
): Finding<'engine_changed'> => ({
  rule: 'engine_changed',
  key: `engine_changed:${over.engine ?? 'gemini'}`,
  facts: {
    ...found(over),
    engine: 'gemini',
    model: { label: '4 Hydrogen', now: 1, before: 0, previous: '3.5 Flash-Lite' },
    moved: null,
    projects: [{ id: 'p1', name: 'Corvana CRM' }],
    ...over,
  },
});
