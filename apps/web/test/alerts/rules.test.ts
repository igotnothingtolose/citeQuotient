import type { CheckOutcome } from '@cq/alerts';
import { SAMPLE_ALERTS } from '@cq/alerts/sample';
import { ENGINES, type AlertCadence, type SwitchedRule } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { QUIET_CHOICES, RULE_TEXTS, lastSentWords, sovReadiness } from '../../lib/alerts/rules';
import type { JudgedCheck, SentAlert } from '../../lib/alerts/reads';

/* The rules and channels of a project in words (step 14; F7-07, F7-08, F7-10). */

const NOW = new Date('2026-12-05T10:00:00Z');

describe('what each rule looks for (F7-02 to F7-04)', () => {
  it('says it with the rules’ own thresholds, as the prototype has it', () => {
    expect(RULE_TEXTS).toEqual({
      sov_drop:
        'At least 3 points below the previous 4 checks, passes the clustered test, and outside the normal swing. Daily prompts need two drops in a row.',
      new_rival:
        'A name outside the rival list reaches 2% of answers or 3 prompts after staying under 1% for 4 weeks.',
      wrong_fact:
        'A claim that contradicts the facts sheet in at least 2 of 3 runs. Prices and plan names rank highest.',
    });
  });
});

type Series = CheckOutcome['series'][number];
const series = (engine: Series['engine'], checks_left: number, swing_unknown: boolean): Series => ({
  engine,
  outcome: checks_left > 0 || swing_unknown ? 'learning' : 'no_alert',
  checks_left,
  swing_unknown,
});
const judged = (own: readonly Series[], cadence: AlertCadence = 'weekly'): JudgedCheck => ({
  cadence,
  checked_on: '2026-12-03',
  outcome: { live: true, muted: false, series: own, found: [] },
});
const all = (checks_left: number, swing_unknown: boolean) =>
  [null, ...ENGINES].map((engine) => series(engine, checks_left, swing_unknown));

describe('the learning state of the share-of-voice rule (F7-08, section 4.6)', () => {
  it('waits 4 weeks before the first check', () => {
    const before = {
      learning: 'Available after 4 weeks of checks, once each engine’s normal swing is measured.',
      note: null,
    };
    expect(sovReadiness([])).toEqual(before);
    // A check that asked no headline question, or one that cannot be read, says no more.
    expect(sovReadiness([judged([])])).toEqual(before);
    expect(sovReadiness([{ ...judged([]), outcome: { live: 'yes' } }])).toEqual(before);
  });

  it('counts the checks still to come: “available after N more checks”', () => {
    expect(sovReadiness([judged(all(3, false))]).learning).toBe('Available after 3 more checks.');
    expect(sovReadiness([judged(all(1, false))]).learning).toBe('Available after 1 more check.');
    expect(sovReadiness([judged(all(12, false), 'daily')]).learning).toBe(
      'Available after 12 more daily checks.',
    );
  });

  it('says so when more checks alone are not enough: nobody has measured the normal swing (S14-03)', () => {
    expect(sovReadiness([judged(all(2, true))]).learning).toBe(
      'Available after 2 more checks and once each engine’s normal swing is measured.',
    );
    expect(sovReadiness([judged(all(0, true))]).learning).toBe(
      'Available once each engine’s normal swing is measured.',
    );
  });

  it('is over once any series is judged, and names the ones that are not', () => {
    expect(sovReadiness([judged(all(0, false))])).toEqual({ learning: null, note: null });
    const some = [
      series(null, 0, true),
      series('chatgpt', 0, false),
      series('gemini', 0, false),
      series('ai_overview', 2, false),
      series('ai_mode', 0, true),
    ];
    expect(sovReadiness([judged(some)])).toEqual({
      learning: null,
      note: 'Still learning on all engines together, Google AI Overviews (2 more checks) and Google AI Mode.',
    });
  });

  it('tells the weekly prompts from the daily ones, which learn apart (S14-05)', () => {
    expect(sovReadiness([judged(all(1, false)), judged(all(20, false), 'daily')])).toEqual({
      learning:
        'Weekly prompts: available after 1 more check. Daily prompts: available after 20 more daily checks.',
      note: null,
    });
    expect(sovReadiness([judged(all(0, false)), judged(all(20, false), 'daily')])).toEqual({
      learning: null,
      note: 'Daily prompts: still learning, available after 20 more daily checks.',
    });
  });
});

describe('the last alert sent about a rule (F7-07)', () => {
  const sent = (rule: SwitchedRule, over: Partial<SentAlert> = {}): SentAlert => ({
    rule,
    key: SAMPLE_ALERTS[rule].key,
    told_on: '2026-12-03',
    told_facts: { ...SAMPLE_ALERTS[rule].facts },
    closed_at: null,
    ...over,
  });

  it('gives its day and the alert in a few words', () => {
    expect(lastSentWords(sent('sov_drop'), NOW)).toBe('3 Dec · Google AI Mode 18% → 9%');
    expect(lastSentWords(sent('new_rival'), NOW)).toBe('3 Dec · Ledgerly');
    expect(
      lastSentWords(sent('wrong_fact', { told_on: '2026-10-22', closed_at: '2026-11-19T09:00:00Z' }), NOW),
    ).toBe('22 Oct · ChatGPT: “₹499 a month” (closed 19 Nov)');
  });

  it('is none before the first, and only a day when its numbers cannot be read', () => {
    expect(lastSentWords(null, NOW)).toBe('None');
    expect(lastSentWords(sent('new_rival', { told_facts: null }), NOW)).toBe('3 Dec');
  });
});

describe('quiet hours to choose from (F7-07)', () => {
  it('start between 18:00 and 23:00, end at 9:00, or are off', () => {
    expect(QUIET_CHOICES.map(({ label }) => label)).toEqual([
      '18:00 – 09:00',
      '19:00 – 09:00',
      '20:00 – 09:00',
      '21:00 – 09:00',
      '22:00 – 09:00',
      '23:00 – 09:00',
      'Off',
    ]);
    expect(QUIET_CHOICES.at(-1)!.value).toBe('');
  });
});
