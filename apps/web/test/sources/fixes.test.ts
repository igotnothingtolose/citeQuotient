import { EMPTY_BASIS, type Engine, type StoredCell } from '@cq/core';
import { describe, expect, it } from 'vitest';
import type { FixRow } from '../../lib/supabase/database';
import { AS_NOW, measurable, ownerOfValue, ownerValue, type Question } from '../../lib/sources/fix-choices';
import {
  answersOfFix,
  evidenceView,
  fixList,
  fixSub,
  ownerWords,
  presenceWords,
  questionLines,
  questionsOf,
  sharedEngines,
  targetWords,
} from '../../lib/sources/fixes';
import {
  BASE,
  CORVANA,
  FIXES,
  NOW,
  REAL_RISE,
  TARGETS,
  fix,
  fixId,
  prompt,
  promptId,
  targetsOfFix,
} from './rows';

/*
 * The fix list in words (step 12 sections 4.5 and 4.7; F5-09, F5-11, F5-12), over section 5's fixture:
 * its order, its owners, its questions, and what may be said of a change after a fix.
 */

const PRIYA = 'aaaaaaaa-0000-4000-8000-000000000001';
const RAVI = 'aaaaaaaa-0000-4000-8000-000000000002';
const PEOPLE = [
  { id: PRIYA, name: 'Priya Shah' },
  { id: RAVI, name: 'Ravi Menon' },
];
const VERSIONS = Array.from({ length: 12 }, (_, index) => prompt(index + 1));
const QUESTIONS = questionsOf(VERSIONS);
const context = { targets: TARGETS, questions: QUESTIONS, people: PEOPLE, now: NOW };
const list = (...fixes: FixRow[]) => fixList(fixes, context);

describe('the list (F5-09)', () => {
  it('shows section 5’s four fixes: what is under way first, then to do, done and won', () => {
    const { lines, open } = list(...FIXES);
    expect(open).toBe(2);
    expect(lines.map((line) => [line.title, line.targets, line.owner, line.status, line.due])).toEqual([
      ['Get listed on “PipeLoop alternatives”', '4', 'Agency content lead', 'in_progress', '20 Dec'],
      ['Publish a Corvana vs PipeLoop comparison page', '4', 'Client marketing', 'todo', '10 Jan 2027'],
      ['Add FAQ schema to the pricing page', '3', 'Agency developer', 'done', '10 Nov'],
      ['Correct the old ₹499 price on the About page', '2', 'Client', 'won', null],
    ]);
    expect(lines.map((line) => line.statusNote)).toEqual([
      null,
      null,
      'Measuring until 20 Dec',
      'Confirmed 24 Nov',
    ]);
  });

  it('puts low priority under the rest, and the nearest due date first', () => {
    const { lines } = list(
      fix(1, { priority: 'low', due_on: '2026-12-06' }),
      fix(2, { created_at: '2026-11-01T00:00:00Z' }),
      fix(3, { created_at: '2026-11-02T00:00:00Z' }),
      fix(4, { due_on: '2026-12-30' }),
      fix(5, { due_on: '2026-12-10' }),
    );
    expect(lines.map((line) => line.title)).toEqual(['Fix 5', 'Fix 4', 'Fix 3', 'Fix 2', 'Fix 1']);
    expect(lines.at(-1)!.low).toBe(true);
  });

  it('marks a fix new for a week, until somebody starts it', () => {
    const recent = '2026-12-01T09:00:00Z';
    const { lines } = list(
      fix(1, { created_at: recent }),
      fix(2, { created_at: recent, status: 'in_progress' }),
      fix(3, { created_at: '2026-11-27T09:00:00Z' }),
    );
    expect(Object.fromEntries(lines.map((line) => [line.title, line.isNew]))).toEqual({
      'Fix 1': true,
      'Fix 2': false,
      'Fix 3': false,
    });
  });
});

describe('target questions (F5-09)', () => {
  it('counts them, and names the engines when not all are meant', () => {
    const only = (...engines: Engine[]) => engines;
    expect(targetWords(targetsOfFix(1, 4), QUESTIONS)).toBe('4');
    expect(targetWords(targetsOfFix(1, 4, only('chatgpt')), QUESTIONS)).toBe('4 on ChatGPT');
    expect(targetWords(targetsOfFix(1, 12, only('chatgpt')), QUESTIONS)).toBe('All 12 on ChatGPT');
    expect(targetWords(targetsOfFix(1, 2, only('ai_mode', 'gemini')), QUESTIONS)).toBe(
      '2 on Gemini and AI Mode',
    );
    expect(targetWords([], QUESTIONS)).toBe('0');
    // Questions on different engines are counted, and each says its own in the drawer.
    const mixed = [...targetsOfFix(1, 1), { ...targetsOfFix(1, 2)[1]!, engines: only('chatgpt') }];
    expect(sharedEngines(mixed)).toBeNull();
    expect(targetWords(mixed, QUESTIONS)).toBe('2');
  });

  it('says “all” of the questions a headline counts: no branded ones, no paused ones', () => {
    const versions = [
      ...VERSIONS.slice(0, 2),
      prompt(3, { is_branded: true }),
      prompt(4, { status: 'paused' }),
      prompt(5, { superseded_at: '2026-12-01T00:00:00Z' }),
    ];
    expect(targetWords(targetsOfFix(1, 2, ['chatgpt']), questionsOf(versions))).toBe('All 2 on ChatGPT');
  });

  it('opens each question’s own answers, on its engine when there is one', () => {
    const versions = [prompt(1), prompt(2, { is_branded: true }), prompt(3, { status: 'paused' })];
    const [first, branded, paused] = questionLines(
      BASE,
      targetsOfFix(1, 3, ['chatgpt']),
      questionsOf(versions),
    );
    expect(first).toMatchObject({
      href: `${BASE}/answers?engine=chatgpt&prompt=${promptId(1)}`,
      engines: 'on ChatGPT',
      branded: false,
    });
    expect(branded).toMatchObject({
      href: `${BASE}/answers?engine=chatgpt&prompt=${promptId(2)}&branded=1`,
      branded: true,
    });
    expect(paused!.paused).toBe(true);
  });

  it('warns while a fix is written that its questions cannot show a change', () => {
    const weekly = (count: number, branded = false): Question[] =>
      Array.from({ length: count }, (_, index) => ({
        id: String(index),
        text: '',
        branded,
        paused: false,
        schedule: 'weekly',
      }));
    const all: Engine[] = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'];
    expect(measurable(weekly(3), all)).toBeNull();
    expect(measurable(weekly(2), all)).toBe(
      '96 runs in 4 weeks, and a before-and-after verdict needs 100 in each window. Choose more questions or engines, or “Won” will need a note.',
    );
    expect(measurable(weekly(8), ['chatgpt'])).toContain('96 runs');
    expect(measurable([], all)).toBe(
      'Without target questions nothing is measured, and “Won” will need a note.',
    );
    expect(measurable(weekly(3, true), all)).toContain('Branded questions are not counted');
  });
});

describe('owners (F5-09)', () => {
  it('names a role, a person or both, and nobody', () => {
    const words = (owner_role: string | null, owner_id: string | null) =>
      ownerWords({ owner_role, owner_id }, PEOPLE);
    expect(words('Client marketing', null)).toBe('Client marketing');
    expect(words(null, PRIYA)).toBe('Priya Shah');
    expect(words('Agency content lead', PRIYA)).toBe('Agency content lead · Priya Shah');
    expect(words(null, null)).toBe('Unassigned');
    expect(words(null, 'bbbbbbbb-0000-4000-8000-000000000009')).toBe('Somebody no longer on the team');
  });

  it('keeps what the menu has no choice for as a choice of its own', () => {
    expect(ownerValue({ role: null, person: null }, PEOPLE)).toBe('');
    expect(ownerValue({ role: 'Client', person: null }, PEOPLE)).toBe('role:Client');
    expect(ownerValue({ role: 'Freelance writer', person: null }, PEOPLE)).toBe(AS_NOW);
    expect(ownerValue({ role: null, person: RAVI }, PEOPLE)).toBe(`person:${RAVI}`);
    expect(ownerValue({ role: 'Client', person: RAVI }, PEOPLE)).toBe(AS_NOW);
    expect(ownerValue({ role: null, person: promptId(1) }, PEOPLE)).toBe(AS_NOW);
  });

  it('reads the menu’s choice back, and nothing else', () => {
    expect(ownerOfValue('')).toEqual({ role: null, person: null });
    expect(ownerOfValue('role:Client marketing')).toEqual({ role: 'Client marketing', person: null });
    expect(ownerOfValue(`person:${PRIYA.toUpperCase()}`)).toEqual({ role: null, person: PRIYA });
    for (const other of [AS_NOW, 'person:priya', 'Client', null, 3]) expect(ownerOfValue(other)).toBeNull();
  });
});

describe('“Won” is suggested, never set (F5-11, F5-12)', () => {
  const done = (extra: Partial<FixRow> = {}) =>
    fix(1, {
      title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
      status: 'done',
      done_at: '2026-10-14T09:00:00Z',
      evidence: REAL_RISE,
      won_supported: true,
      ...extra,
    });
  const six = { ...context, targets: targetsOfFix(1, 6) };
  const suggested = (row: FixRow) => fixList([row], six).suggestions;

  it('says what moved, by how much, and that it proves nothing about why', () => {
    expect(suggested(done())).toEqual([
      {
        id: fixId(1),
        title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
        text: 'Presence on the 6 target questions rose from 17 of 288 runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after. This is a change on the targeted questions, not proof the fix alone caused it.',
      },
    ]);
    expect(fixList([done()], six).lines[0]!.supported).toBe(true);
  });

  it('is not suggested without the evidence, before the fix is done, or once it is won', () => {
    expect(suggested(done({ won_supported: false }))).toEqual([]);
    expect(suggested(done({ evidence: null }))).toEqual([]);
    expect(suggested(done({ status: 'in_progress', done_at: null }))).toEqual([]);
    expect(suggested(done({ status: 'won', won_at: '2026-11-24T09:00:00Z' }))).toEqual([]);
  });

  it('stays put off until another week of answers is in', () => {
    expect(suggested(done({ dismissed_weeks: 4 }))).toEqual([]);
    expect(suggested(done({ dismissed_weeks: 3 }))).toHaveLength(1);
  });

  it('shows the change with its test, and colours it only when it is real', () => {
    const view = (row: FixRow, count = 6) => evidenceView(row, targetsOfFix(1, count), QUESTIONS, NOW);
    expect(view(done())).toEqual({
      tone: 'acc',
      icon: 'trendup',
      title: 'Before and after: real change.',
      text: 'Presence on the 6 target questions rose from 17 of 288 runs (5.9%) in the 4 weeks before to 49 of 288 (17.0%) in weeks 2 to 5 after.',
      zEff: '2.82',
      notes: ['This is a change on the targeted questions, not proof the fix alone caused it.'],
    });
    const fell = { ...REAL_RISE, before: REAL_RISE.after, after: REAL_RISE.before, delta: -REAL_RISE.delta };
    expect(view(done({ evidence: fell }))).toMatchObject({ tone: 'warn', icon: 'trenddown' });
    const swing = { ...REAL_RISE, z_eff: 1.1, verdict: 'within_normal_swing' };
    expect(view(done({ evidence: swing }))).toMatchObject({
      tone: 'plain',
      title: 'Before and after: within normal swing.',
      notes: [],
    });
  });

  it('says how long it is measured, and what it still needs', () => {
    const faq = FIXES.find((row) => row.type === 'add_schema')!;
    expect(evidenceView(faq, targetsOfFix(3, 3), QUESTIONS, NOW)).toEqual({
      tone: 'plain',
      icon: 'clock',
      title: 'Measuring until 20 Dec 2026.',
      text: 'A verdict needs at least 2 weeks of “after” data and 100 runs in each window. Before: 22 of 144 runs (15.3%).',
      zEff: null,
      notes: [],
    });
    // The last week is in, and there were never enough runs.
    const later = new Date('2026-12-21T10:00:00Z');
    expect(evidenceView(faq, targetsOfFix(3, 3), QUESTIONS, later)).toMatchObject({
      icon: 'info',
      title: 'Measured until 20 Dec 2026.',
      text: 'No verdict: 144 runs in the 4 weeks before and 72 in weeks 2 to 5 after. A verdict needs at least 2 weeks of “after” data and 100 runs in each window.',
    });
    expect(fixList([faq], { ...context, now: later }).lines[0]!.statusNote).toBe('Measured: no verdict');
    // Nothing is counted yet, or there is nothing to count.
    expect(evidenceView({ ...faq, evidence: null }, targetsOfFix(3, 3), QUESTIONS, NOW)!.title).toBe(
      'Measuring until 20 Dec 2026.',
    );
    expect(evidenceView(faq, [], QUESTIONS, NOW)!.title).toBe('Nothing to measure.');
    expect(evidenceView(fix(1), [], QUESTIONS, NOW)).toBeNull();
  });

  it('says that a verdict before the last week may still move', () => {
    const soon = done({ done_at: '2026-11-10T09:00:00Z' });
    expect(evidenceView(soon, targetsOfFix(1, 6), QUESTIONS, NOW)!.notes.at(-1)).toBe(
      'Measuring goes on until 20 Dec 2026.',
    );
  });
});

describe('presence on a fix’s questions in the latest check (DR-02, SP-35)', () => {
  const cell = (index: number, engine: Engine, k: number, extra: Partial<StoredCell> = {}): StoredCell => ({
    prompt_id: promptId(index),
    engine,
    state: null,
    runs: 3,
    brands: [
      { key: CORVANA, brand_id: CORVANA, name: 'Corvana CRM', role: 'client', k, average_position: 2 },
    ],
    check_id: `check-${index}`,
    checked_on: '2026-11-30',
    intent: 'discovery',
    language: 'en',
    branded: false,
    sources: [],
    basis: {
      ...EMPTY_BASIS,
      runs: 3,
      n_valid: 3,
      n_requested: 3,
      coverage: 1,
      model_labels: [{ engine, label: engine === 'chatgpt' ? 'gpt-6' : null }],
    },
    ...extra,
  });
  const client = { id: CORVANA, short: 'Corvana' };
  const words = (cells: StoredCell[], targets = targetsOfFix(1, 2)) =>
    presenceWords(cells, targets, QUESTIONS, client);

  it('counts the runs that name the client, with the coverage and the models behind them', () => {
    expect(
      words([cell(1, 'chatgpt', 2), cell(1, 'ai_mode', 0), cell(2, 'chatgpt', 1), cell(5, 'chatgpt', 3)]),
    ).toEqual({
      text: 'Corvana is named in 3 of 9 runs on these questions in the latest check (33.3%).',
      basis: '9 valid answers of 9 · AI Mode (no model label disclosed) and ChatGPT (gpt-6)',
    });
  });

  it('says how many of the questions were checked, and that none was', () => {
    expect(words([cell(1, 'chatgpt', 2)])!.basis).toContain('1 of 2 questions checked');
    expect(words([])).toEqual({ text: 'These questions have not been checked yet.', basis: null });
    const none = { state: 'no_ai_overview', runs: 0, brands: [] } as const;
    expect(words([cell(1, 'ai_overview', 0, none)])!.text).toBe(
      'No runs to count on these questions in the latest check (No AI Overview).',
    );
    expect(words([], [])).toBeNull();
  });

  it('counts nothing on questions that name the client themselves', () => {
    const versions = [prompt(1, { is_branded: true })];
    expect(
      presenceWords(
        [cell(1, 'chatgpt', 3, { branded: true })],
        targetsOfFix(1, 1),
        questionsOf(versions),
        client,
      ),
    ).toEqual({
      text: 'These questions name Corvana themselves, so nothing is counted on them.',
      basis: null,
    });
  });
});

describe('a fix, open', () => {
  it('has its owner, status and due date under its title', () => {
    const [faq, fact] = FIXES;
    expect(fixSub(faq!, PEOPLE)).toBe('Agency developer · Done · due 10 Nov 2026');
    expect(fixSub(fact!, PEOPLE)).toBe('Client · Won');
  });

  it('opens the answers that cite its page, else those of its first question', () => {
    const lines = questionLines(BASE, targetsOfFix(1, 2), QUESTIONS);
    expect(answersOfFix(BASE, { id: 'c1', answers: 6 }, lines)).toBe(`${BASE}/answers?source=c1`);
    expect(answersOfFix(BASE, { id: 'c1', answers: 0 }, lines)).toBe(`${BASE}/answers?prompt=${promptId(1)}`);
    expect(answersOfFix(BASE, null, [])).toBeNull();
  });
});
