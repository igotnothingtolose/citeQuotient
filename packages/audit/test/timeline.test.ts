import { KEY_PAGES } from '@cq/onboarding';
import { describe, expect, it } from 'vitest';
import {
  KEY_PAGES_READ,
  auditStages,
  auditSteps,
  elapsedWords,
  enoughAnswers,
  failureWords,
  type AuditProgress,
  type StagesInput,
} from '../src';

const START = new Date('2026-09-07T05:08:00Z');
const at = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000);

const collecting = (over: Partial<AuditProgress> = {}): AuditProgress => ({
  state: 'collecting',
  startedAt: START,
  submittedAt: at(1),
  liveAt: null,
  pagesAt: null,
  closedAt: null,
  requested: 240,
  answered: 0,
  failed: 0,
  extracted: 0,
  ...over,
});

describe('what the worker does next (step 10 section 4.1)', () => {
  it('prepares, then submits', () => {
    expect(auditSteps(collecting({ state: 'drafting', submittedAt: null, requested: 0 }), at(0))).toEqual([
      'prepare',
    ]);
    expect(auditSteps(collecting({ submittedAt: null, requested: 0 }), at(1))).toEqual(['submit']);
  });

  it('waits while questions are being edited, and once it is over', () => {
    for (const state of ['review', 'published', 'failed'] as const)
      expect(auditSteps(collecting({ state }), at(30))).toEqual([]);
  });

  it('asks again for the missing answers at minute 6, once (F1-08)', () => {
    const slow = collecting({ answered: 226, extracted: 150 });
    expect(auditSteps(slow, at(5.9))).toEqual([]);
    expect(auditSteps(slow, at(6))).toEqual(['live']);
    expect(auditSteps({ ...slow, liveAt: at(6) }, at(6.2))).toEqual([]);
  });

  it('asks again at once when nothing is on its way any more: only failed requests are missing', () => {
    const failed = collecting({ answered: 238, failed: 2, extracted: 238, pagesAt: at(3) });
    expect(auditSteps(failed, at(3.5))).toEqual(['live']);
    // Their Live try failed too: there is nothing left to wait for.
    expect(auditSteps({ ...failed, liveAt: at(3.5) }, at(4))).toEqual(['close']);
  });

  it('closes at minute 9 with whatever came back', () => {
    const slow = collecting({ answered: 236, extracted: 230, liveAt: at(6), pagesAt: at(5) });
    expect(auditSteps(slow, at(8.9))).toEqual([]);
    expect(auditSteps(slow, at(9))).toEqual(['close']);
  });

  it('closes early when every answer is in and read', () => {
    expect(auditSteps(collecting({ answered: 240, extracted: 240 }), at(3))).toEqual(['close']);
    expect(auditSteps(collecting({ answered: 240, extracted: 239, pagesAt: at(2) }), at(3))).toEqual([]);
  });

  it('starts on the most-cited pages once most answers are read', () => {
    expect(auditSteps(collecting({ answered: 200, extracted: 191 }), at(3))).toEqual([]);
    expect(auditSteps(collecting({ answered: 200, extracted: 192 }), at(3))).toEqual(['pages']);
    expect(auditSteps(collecting({ answered: 200, extracted: 192, pagesAt: at(3) }), at(3.1))).toEqual([]);
    // Or by minute 6.5, so they are read by the time it closes.
    expect(auditSteps(collecting({ answered: 120, extracted: 100, liveAt: at(6) }), at(6.5))).toEqual([
      'pages',
    ]);
    expect(auditSteps(collecting({ answered: 0, extracted: 0, liveAt: at(6) }), at(7))).toEqual([]);
  });

  it('waits half a minute at most for the last answers to be read before scoring (F1-19)', () => {
    const closed = collecting({ state: 'scoring', closedAt: at(9), answered: 236, extracted: 230 });
    expect(auditSteps(closed, at(9.4))).toEqual([]);
    expect(auditSteps(closed, at(9.5))).toEqual(['score']);
    expect(auditSteps({ ...closed, extracted: 236 }, at(9.1))).toEqual(['score']);
  });
});

describe('enough answers to publish', () => {
  it('needs half of them: one engine may be missing altogether', () => {
    expect(enoughAnswers(240, 180)).toBe(true);
    expect(enoughAnswers(240, 120)).toBe(true);
    expect(enoughAnswers(240, 119)).toBe(false);
    expect(enoughAnswers(0, 0)).toBe(false);
  });
});

describe('the progress view', () => {
  const input = (over: Partial<StagesInput> = {}): StagesInput => ({
    state: 'collecting',
    questions: 20,
    requested: 240,
    answered: 130,
    extracted: 110,
    times: { drafted: 32, site: 48, submitted: 55 },
    seconds: 180,
    whiteLabel: true,
    ...over,
  });
  const states = (over: Partial<StagesInput> = {}): string[] =>
    auditStages(input(over)).map((stage) => `${stage.key} ${stage.state}`);

  it('shows each stage done, running or waiting, with live coverage', () => {
    expect(states()).toEqual([
      'questions done',
      'site done',
      'submit done',
      'collect running',
      'live waiting',
      'extract running',
      'pages waiting',
      'score waiting',
      'publish waiting',
    ]);
    const collect = auditStages(input()).find((stage) => stage.key === 'collect');
    expect(collect?.detail).toBe('130 of 240 answers in');
    expect(auditStages(input())[0]?.at).toBe(32);
  });

  it('says what is being read before there are questions', () => {
    const [questions, site, submit] = auditStages(
      input({
        state: 'drafting',
        questions: 0,
        requested: 0,
        answered: 0,
        extracted: 0,
        times: {},
        seconds: 5,
      }),
    );
    expect(questions).toMatchObject({
      state: 'running',
      detail: 'Reading the home, about and pricing pages',
    });
    expect(site?.state).toBe('running');
    expect(submit).toMatchObject({ state: 'waiting', detail: 'Every question on 4 engines, 3 times each' });
  });

  it('marks the straggler rule as not needed when every answer came in time', () => {
    const done = {
      drafted: 32,
      site: 48,
      submitted: 55,
      closed: 290,
      extracted: 300,
      pages: 310,
      scored: 320,
    };
    expect(states({ state: 'published', times: { ...done, published: 330 } })).toEqual([
      'questions done',
      'site done',
      'submit done',
      'collect done',
      'live not_needed',
      'extract done',
      'pages done',
      'score done',
      'publish done',
    ]);
    expect(states({ seconds: 365 })).toContain('live running');
    expect(states({ state: 'scoring', times: { ...done, live: 360, live_done: 420 } })).toContain(
      'live done',
    );
  });

  it('names the branding the report will carry', () => {
    expect(auditStages(input()).at(-1)?.detail).toBe('Web report and PDF in your branding');
    expect(auditStages(input({ whiteLabel: false })).at(-1)?.detail).toBe(
      'Web report and PDF in our branding',
    );
  });

  it('counts the key pages the onboarding package reads', () => {
    expect(KEY_PAGES_READ).toBe(KEY_PAGES.length);
  });

  it('writes times and failures in plain words', () => {
    expect(elapsedWords(462)).toBe('7m 42s');
    expect(elapsedWords(125)).toBe('2m 05s');
    expect(elapsedWords(8)).toBe('8s');
    expect(failureWords('answers')).toContain('Too few answers');
    expect(failureWords('answers')).toContain('does not count against your plan');
    expect(failureWords('something new')).toContain('Something went wrong on our side');
    expect(failureWords(null)).not.toMatch(/DataForSEO/i);
  });
});
