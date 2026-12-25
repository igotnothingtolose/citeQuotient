import { describe, expect, it } from 'vitest';
import { meterRows, periodFrom, type MeterInput, type MeterKind } from '../src/index';

const { start, end } = periodFrom('2026-11-21', 'month');
const day18 = new Date('2026-12-08T06:00:00Z');
const starter: MeterInput = {
  planKind: 'paid',
  agency: true,
  period: { start: start.toISOString(), end: end.toISOString() },
  limits: { projects: 5, prompts: 100, daily_prompts: 0, audits: 10 },
  used: { projects: 1, prompts: 10, daily_prompts: 0, audits: 0 },
  answers: 0,
};
const row = (kind: MeterKind, input: Partial<MeterInput>) =>
  meterRows({ ...starter, ...input }, day18).find((each) => each.kind === kind)!;
const used = (kind: 'projects' | 'prompts' | 'audits', n: number) =>
  row(kind, { used: { ...starter.used, [kind]: n } });

describe('the usage meter (F8-07, F8-08)', () => {
  it('warns from 80% and is full at 100%, and says what the limit stops and what goes on', () => {
    expect(used('prompts', 79)).toMatchObject({ tone: 'ok', gate: null, share: 0.79 });
    expect(used('prompts', 80)).toMatchObject({ tone: 'warn', gate: '20 left' });
    expect(used('prompts', 100)).toMatchObject({
      tone: 'full',
      gate: 'Limit reached: tracking keeps running; new ones wait for an upgrade or a free place',
    });
    expect(used('audits', 8)).toMatchObject({
      tone: 'warn',
      gate: '2 left this period',
      pace: 'Runs out around day 23',
    });
    expect(used('audits', 10)).toMatchObject({
      tone: 'full',
      pace: 'All used',
      gate: 'Limit reached: tracking keeps running; new audits wait for an upgrade or the next period',
    });
  });

  it('promises a trial no next period, and Free no tracking', () => {
    const all = { ...starter.used, audits: 10 };
    expect(row('audits', { planKind: 'trial', used: all }).gate).toBe(
      'Limit reached: tracking keeps running; new audits wait for an upgrade',
    );
    expect(row('audits', { planKind: 'pilot', used: { ...all, audits: 9 } }).gate).toBe(
      '1 left in your pilot',
    );
    expect(row('audits', { planKind: 'free', used: all }).gate).toBe(
      'Limit reached: new audits wait for an upgrade or the next period',
    );
    expect(row('prompts', { planKind: 'free', limits: { ...starter.limits, prompts: 0 } })).toMatchObject({
      share: null,
      tone: 'ok',
      pace: 'Not included on this plan',
      gate: null,
    });
  });

  it('says no pace and no gate once the plan has stopped', () => {
    const rows = meterRows(
      { ...starter, used: { ...starter.used, audits: 10 }, answers: 900, stopped: true },
      day18,
    );
    expect(rows.map(({ pace, gate }) => [pace, gate])).toEqual(rows.map(() => [null, null]));
    expect(rows.find((each) => each.kind === 'audits')).toMatchObject({ used: 10, limit: 10, tone: 'full' });
  });

  it('stays full after a move to a smaller plan left more than it allows', () => {
    expect(used('projects', 7)).toMatchObject({ tone: 'full', share: 1.4 });
  });

  it('tells how long the audits last', () => {
    expect(used('audits', 0).pace).toBe('Plenty left');
    expect(used('audits', 6).pace).toBe('Runs out around day 30');
    expect(used('audits', 2).pace).toBe('Enough for the period at this pace');
    const trial = { planKind: 'trial', used: { ...starter.used, audits: 1 } } as const;
    expect(row('audits', trial).pace).toBe('Enough for the trial at this pace');
  });

  it('shows no limit and nothing included as what they are', () => {
    const scale = { limits: { projects: null, prompts: null, daily_prompts: null, audits: null } };
    expect(row('audits', scale)).toMatchObject({ limit: null, share: null, tone: 'ok', pace: 'Not limited' });
    expect(row('daily_prompts', scale).pace).toBe('Run once a day');
    expect(row('daily_prompts', {})).toMatchObject({ limit: 0, share: null, tone: 'ok', gate: null });
  });

  it('words a brand’s plan for a brand', () => {
    const brand = {
      agency: false,
      limits: { projects: 1, prompts: 25, daily_prompts: 0, audits: 0 },
    };
    const rows = meterRows({ ...starter, ...brand }, day18);
    expect(rows.map(({ label, pace }) => [label, pace])).toEqual([
      ['Projects', 'Brand plans track one brand'],
      ['Tracked prompts', 'Stays at 10'],
      ['Daily prompts', 'Not included on this plan'],
      ['Audits', 'Not included on this plan'],
      ['Answers collected', 'None yet this period'],
    ]);
  });

  it('rounds an estimate to what it can say', () => {
    expect(row('answers', { answers: 4_387 }).pace).toBe('About 7,300 at this pace');
    expect(row('answers', { answers: 87 }).pace).toBe('About 150 at this pace');
    expect(row('answers', { answers: 12 }).pace).toBe('About 20 at this pace');
  });
});
