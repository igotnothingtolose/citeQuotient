import { describe, expect, it } from 'vitest';
import { addDays, type Engine } from '@cq/core';
import {
  isWorse,
  settle,
  settleNote,
  tellingOf,
  type Finding,
  type KnownAlert,
  type SeriesOutcome,
  type SeriesVerdict,
  type Verdict,
} from '../src';
import { engineChanged, newRival, sovDrop, wrongFact } from './findings';
import { WEEK } from './world';

/* What repeats, what is told again and what is over (F7-05, F7-11; step 14 sections 4.3 and 4.7). */

const ON = { sov_drop: true, new_rival: true, wrong_fact: true };
const later = (days: number): string => addDays(WEEK, days);

const verdict = (findings: readonly Finding[], over: Partial<Verdict> = {}): Verdict => ({
  on: later(7),
  week: later(7),
  cadence: 'weekly',
  findings,
  series: [],
  thin: [],
  queued: [],
  heard: new Set<Engine>(['chatgpt', 'gemini', 'ai_overview', 'ai_mode']),
  ...over,
});
const known = (finding: Finding, over: Partial<KnownAlert> = {}): KnownAlert => ({
  finding,
  open: true,
  told: { on: finding.facts.on, finding },
  quiet_checks: 0,
  ...over,
});
const settled = (
  now: Verdict,
  before: readonly KnownAlert[],
  over: Partial<Parameters<typeof settle>[0]> = {},
) => settle({ verdict: now, known: before, rules: ON, muted: false, ...over });

/** A series judged with this share of voice. */
const judged = (outcome: SeriesOutcome, x: number, engine: Engine | null = 'ai_mode'): SeriesVerdict => ({
  engine,
  outcome,
  judgement: {
    outcome: outcome === 'held' ? 'no_alert' : outcome,
    check: {
      on: later(7),
      tally: { x: x * 200, n: 200 },
      valid: 75,
      requested: 75,
      partial: false,
      prompts: [],
    },
    drop: { outcome: 'no_alert', mu: 0.16, x, delta: 0.16 - x, test: null, band: 0.04 },
    coverage: { now: 1, normal: 1, low: false },
    earlier: [],
    checks_left: 0,
    swing_unknown: false,
  },
});

describe('the same alert is not told twice within 7 days (F7-05)', () => {
  const again = (
    days: number,
    over: Partial<KnownAlert> = {},
    now: Finding = wrongFact({ on: later(days) }),
  ) => tellingOf(now, known(wrongFact(), over));

  it('is told when it is new', () => {
    expect(tellingOf(wrongFact(), undefined)).toBe('new');
    expect(settled(verdict([wrongFact()]), []).found).toEqual([{ finding: wrongFact(), told: 'new' }]);
  });

  it.each([0, 1, 3, 6, 7])('stays quiet %i days later', (days) => {
    expect(again(days)).toBeNull();
  });

  it('is told that it still stands once more than 7 days are over', () => {
    expect(again(8)).toBe('still');
    // The next weekly check is 7 days on, so a weekly alert is repeated at the one after it.
    expect(again(14)).toBe('still');
  });

  it('is new again when it had gone away, and quiet when it comes straight back', () => {
    expect(again(3, { open: false })).toBeNull();
    expect(again(14, { open: false })).toBe('new');
  });

  it('is told at once when it got worse', () => {
    expect(again(1, {}, wrongFact({ on: later(1), prompts: 3 }))).toBe('worse');
    expect(again(1, { open: false }, wrongFact({ on: later(1), prompts: 3 }))).toBe('worse');
  });

  it('is told once of a new brand, which is new again only after 4 quiet weeks', () => {
    const at = (days: number, over: Partial<KnownAlert> = {}) =>
      tellingOf(newRival({ on: later(days) }), known(newRival(), over));
    for (const days of [1, 8, 14, 35]) expect(at(days)).toBeNull();
    expect(at(28, { open: false })).toBeNull();
    expect(at(35, { open: false })).toBe('new');
    expect(tellingOf(newRival({ on: later(8), answers: 22 }), known(newRival()))).toBe('worse');
  });

  it('is told after a mute, if it is still there', () => {
    const muted = settled(verdict([wrongFact()]), [], { muted: true });
    expect(muted.found).toEqual([{ finding: wrongFact(), told: null }]);
    expect(tellingOf(wrongFact({ on: later(7) }), known(wrongFact(), { told: null }))).toBe('new');
  });
});

describe('worse (F7-05)', () => {
  it('is 3 more points for a drop', () => {
    expect(isWorse(sovDrop({ now: 0.06 }), sovDrop())).toBe(true);
    expect(isWorse(sovDrop({ now: 0.07 }), sovDrop())).toBe(false);
    expect(isWorse(sovDrop({ now: 0.12 }), sovDrop())).toBe(false);
  });

  it('is another question for a wrong fact, and 2 points of answers for a new brand', () => {
    expect(isWorse(wrongFact({ prompts: 3 }), wrongFact())).toBe(true);
    expect(isWorse(wrongFact({ prompts: 2 }), wrongFact())).toBe(false);
    expect(isWorse(newRival({ answers: 22 }), newRival())).toBe(true);
    expect(isWorse(newRival({ answers: 21 }), newRival())).toBe(false);
  });

  it('never sets a week’s figures against a day’s', () => {
    expect(isWorse(sovDrop({ now: 0.01, cadence: 'daily' }), sovDrop())).toBe(false);
  });
});

describe('when an alert is over (F7-11)', () => {
  const drop = known(sovDrop());
  const next = (series: readonly SeriesVerdict[], over: Partial<Verdict> = {}) =>
    settled(verdict([], { series, ...over }), [drop]);

  it('a drop closes at the next judged check that does not fire, saying which way', () => {
    expect(next([judged('no_alert', 0.17)]).closed).toEqual([
      { key: 'sov_drop:ai_mode', reason: 'recovered' },
    ]);
    expect(next([judged('no_alert', 0.1)]).closed).toEqual([
      { key: 'sov_drop:ai_mode', reason: 'new_level' },
    ]);
  });

  it('a drop stays open while nothing can be said of it', () => {
    for (const outcome of ['partial', 'low_coverage', 'held'] as const)
      expect(next([judged(outcome, 0.17)])).toEqual({ found: [], quiet: [], closed: [] });
    expect(next([])).toEqual({ found: [], quiet: [], closed: [] });
    // A daily check says nothing of the weekly prompts, nor another engine of this one.
    expect(next([judged('no_alert', 0.17)], { cadence: 'daily' }).closed).toEqual([]);
    expect(next([judged('no_alert', 0.17, 'gemini')]).closed).toEqual([]);
  });

  it('a drop closes when the prompts changed and there is nothing to compare it with', () => {
    expect(next([judged('learning', 0.17)]).closed).toEqual([
      { key: 'sov_drop:ai_mode', reason: 'not_comparable' },
    ]);
  });

  it('a claim closes when three checks in a row do not repeat it', () => {
    const quiet = (checks: number) => settled(verdict([]), [known(wrongFact(), { quiet_checks: checks })]);
    expect(quiet(0)).toMatchObject({ quiet: [{ quiet_checks: 1 }], closed: [] });
    expect(quiet(1)).toMatchObject({ quiet: [{ quiet_checks: 2 }], closed: [] });
    expect(quiet(2)).toMatchObject({ quiet: [], closed: [{ reason: 'not_seen' }] });
  });

  it('a claim is not gone because its engine did not answer, or because another kind of question ran', () => {
    const silent = verdict([], { heard: new Set<Engine>(['gemini']) });
    expect(settled(silent, [known(wrongFact(), { quiet_checks: 2 })])).toEqual({
      found: [],
      quiet: [],
      closed: [],
    });
    const daily = verdict([], { cadence: 'daily' });
    expect(settled(daily, [known(wrongFact(), { quiet_checks: 2 })]).closed).toEqual([]);
  });

  it('a new brand stays open while it is in the queue, with this week’s numbers, and is not told again', () => {
    const { facts, key } = newRival({ answers: 40, on: later(7) });
    const seen = newRival({ link_id: 'the-answer-that-named-it' });
    const result = settled(verdict([], { queued: [{ key, facts }] }), [known(seen)]);
    expect(result).toEqual({
      found: [
        {
          // Its evidence stays the answer it was found with.
          finding: { rule: 'new_rival', key, facts: { ...facts, link_id: 'the-answer-that-named-it' } },
          told: null,
        },
      ],
      quiet: [],
      closed: [],
    });
  });

  it('a new brand is gone after three checks without it, and only checks that could tell count', () => {
    expect(settled(verdict([]), [known(newRival(), { quiet_checks: 2 })]).closed).toEqual([
      { key: 'new_rival:ledgerly', reason: 'not_seen' },
    ]);
    expect(settled(verdict([], { queued: null }), [known(newRival(), { quiet_checks: 2 })])).toEqual({
      found: [],
      quiet: [],
      closed: [],
    });
  });

  it('a rule turned off closes its alerts; closed ones and notes are left alone', () => {
    const rules = { ...ON, wrong_fact: false };
    expect(settled(verdict([]), [known(wrongFact())], { rules }).closed).toEqual([
      { key: 'wrong_fact:chatgpt:price:499', reason: 'rule_off' },
    ]);
    expect(
      settled(verdict([]), [known(wrongFact(), { open: false }), known(engineChanged())], { rules }),
    ).toEqual({
      found: [],
      quiet: [],
      closed: [],
    });
  });
});

describe('one note for an engine’s change (F7-09)', () => {
  const brindle = { id: 'p2', name: 'Brindle Pet Foods' };

  it('is told once, with every project it was held for', () => {
    const first = settleNote(engineChanged(), undefined);
    expect(first.told).toBe('new');
    const second = settleNote(
      engineChanged({ projects: [brindle], moved: 'down', on: later(2) }),
      known(first.finding),
    );
    expect(second.told).toBeNull();
    expect(second.finding.facts).toMatchObject({
      on: WEEK,
      moved: 'down',
      projects: [brindle, { id: 'p1', name: 'Corvana CRM' }],
    });
    // The same project again adds nothing.
    expect(settleNote(engineChanged(), known(second.finding)).finding.facts.projects).toHaveLength(2);
  });

  it('is not told again within 7 days, and is a new note after that', () => {
    expect(settleNote(engineChanged({ on: later(7) }), known(engineChanged())).told).toBeNull();
    const month = settleNote(engineChanged({ on: later(28), projects: [brindle] }), known(engineChanged()));
    expect(month).toMatchObject({ told: 'new', finding: { facts: { projects: [brindle] } } });
  });

  it('says which way the brands moved only when they agree', () => {
    const up = known(engineChanged({ moved: 'up' }));
    expect(settleNote(engineChanged({ moved: 'down' }), up).finding.facts.moved).toBe('mixed');
    expect(settleNote(engineChanged({ moved: 'up' }), up).finding.facts.moved).toBe('up');
    expect(settleNote(engineChanged(), up).finding.facts.moved).toBe('up');
  });
});
