/**
 * The comparisons (step 02 sections 4.4 to 4.6). The Gate 1 port must reproduce the readiness
 * review's figures from the stored answers (testing instruction 5) before it is trusted on the
 * new live check. The Hindi and mobile tests change one setting of the stored run and are read
 * against it. No test reaches DataForSEO: stored answers stand in for collected runs.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ENGINES, type Engine } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { gate1Plan, hindiPlan, mobilePlan, runCli, SIDE_BY_SIDE, type CliDeps } from '../src/commands';
import {
  answerLanguage,
  compareSides,
  comparisonCsv,
  comparisonMarkdown,
  devanagariShare,
  gate1,
  gate1Markdown,
  gate1Rows,
  parseFrequencies,
  ratioText,
  type LiveChecks,
  type Side,
} from '../src/compare';
import { ENDPOINTS } from '../src/engines';
import { FIXTURE_DIR, indianPromptRows, readCsvFile } from '../src/inputs';
import { answerText, type ResultRow, type SavedTask, type TaskRecord } from '../src/report';
import { fakeClock, fakeServices, tempDir } from './fakes';

const CREDENTIALS = {
  DATAFORSEO_LOGIN: 'founder@example.test',
  DATAFORSEO_PASSWORD: 'not-a-real-password-123',
};
const HINDI_PROMPTS = ['A07', 'A08', 'A09', 'A10', 'B07', 'B08', 'B09', 'B10', 'C07', 'C08', 'C09', 'C10'];

const fixtureCsv = (name: string) => readCsvFile(path.join(FIXTURE_DIR, name));
const liveChecks = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'live_checks.json'), 'utf8')) as LiveChecks;
const storedTasks = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'tasks.json'), 'utf8')) as TaskRecord[];
const storedAnswer = (file: string) =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'raw', file), 'utf8')) as SavedTask & {
    data?: Record<string, unknown>;
  };
const tagOf = (t: TaskRecord) => `${t.prompt_id}|${t.surface}|${t.run}`;
const storedByTag = new Map(storedTasks.map((t) => [tagOf(t), t]));

/** What the stored run sent for a tag, as DataForSEO echoed it, less the fields DataForSEO adds. */
function storedRequest(tag: unknown): Record<string, unknown> {
  const file = storedByTag.get(String(tag))?.file;
  if (!file) throw new Error(`no stored answer for ${String(tag)}`);
  const {
    api: _api,
    function: _function,
    se: _se,
    se_type: _seType,
    ...sent
  } = storedAnswer(file).data ?? {};
  return sent;
}

function cli(options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch } = {}) {
  const root = tempDir();
  const lines: string[] = [];
  const deps: CliDeps = {
    env: options.env ?? {},
    fetch: options.fetch ?? (() => Promise.reject(new Error('no network in this test'))),
    log: (line) => lines.push(line),
    confirm: () => Promise.resolve(false),
    clock: fakeClock(),
    runsDir: path.join(root, 'runs'),
    docsDataDir: path.join(root, 'docs-data'),
  };
  return { root, lines, run: (...args: string[]) => runCli(args, deps) };
}

/** A run folder holding stored tasks and their answers, standing in for a collected run. */
function writeRun(dir: string, tasks: readonly TaskRecord[]) {
  mkdirSync(path.join(dir, 'raw'), { recursive: true });
  writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify(tasks));
  for (const task of tasks) {
    if (task.file) copyFileSync(path.join(FIXTURE_DIR, 'raw', task.file), path.join(dir, 'raw', task.file));
  }
}

/** DataForSEO behind one fake fetch: each engine's languages list, with or without hi, and posting. */
function dataForSeo(listsHindi: (engine: Engine) => boolean) {
  const services = fakeServices(fakeClock(), {
    readyAfter: () => 60,
    pingbackToken: 'unused',
    testToken: 'unused',
  });
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const engine = ENGINES.find((e) => ENDPOINTS[e].languages === url.pathname);
    if (!engine) return services.fetch(input, init);
    services.calls.push(`GET ${url.pathname}`);
    const result = [
      { language_name: 'English', language_code: 'en' },
      ...(listsHindi(engine) ? [{ language_name: 'Hindi', language_code: 'hi' }] : []),
    ];
    return Promise.resolve(
      new Response(JSON.stringify({ status_code: 20000, tasks: [{ status_code: 20000, result }] })),
    );
  };
  return { fetch, services };
}

// ---------------------------------------------------------------------------------------------

/** The readiness review's figures (testing instruction 5), as the stored comparison.csv has them. */
const REVIEW = [
  ['chatgpt', '33/35 = 94%', '18/19 = 95%'],
  ['gemini', '22/37 = 59%', '11/13 = 85%'],
  ['ai_overview', '20/27 = 74%', '14/14 = 100%'],
  ['ai_mode', '21/27 = 78%', '7/8 = 88%'],
];

describe('the Gate 1 comparison (section 4.6)', () => {
  const results = gate1(fixtureCsv('summary.csv'), fixtureCsv('surface_overview.csv'), liveChecks);

  it('reproduces the readiness review figures from the stored summary and live_checks.json', () => {
    expect(
      gate1Rows(results).map((r) => [r.surface, r.live_brands_found_by_api, r.every_run_brands_seen_live]),
    ).toEqual(REVIEW);
  });

  it('writes the DataForSEO rows of the stored comparison.csv', () => {
    // The stored 0.00 agreement compared DataForSEO with the failed Bright Data trial (R-02): a
    // second provider this port does not have, so it leaves the column empty as run_test.py does.
    const drop = ({ agreement_between_providers: _, ...rest }: Readonly<Record<string, unknown>>) => rest;
    const stored = fixtureCsv('comparison.csv').filter((r) => r.provider === 'DataForSEO');
    expect(gate1Rows(results).map(drop)).toEqual(stored.map(drop));
    expect(stored.map((r) => r.agreement_between_providers)).toEqual(['0.00', '0.00', '0.00', '0.00']);
    expect(gate1Rows(results).map((r) => r.agreement_between_providers)).toEqual(['', '', '', '']);
  });

  it('reads brands_by_frequency as parse_freq does', () => {
    expect([...parseFrequencies('ROI Hunt (3/3); Sortlist (India) (2/3); no count; ')]).toEqual([
      ['ROI Hunt', [3, 3]],
      ['Sortlist (India)', [2, 3]],
    ]);
    expect(parseFrequencies(undefined).size).toBe(0);
  });

  it('counts only the prompts both the live check and the API have', () => {
    const summary = [
      {
        prompt_id: 'A01',
        surface: 'chatgpt',
        brands_by_frequency: 'Alpha (3/3); Beta (1/3); Gamma (3/3); Zero (0/0)',
      },
      { prompt_id: 'A02', surface: 'chatgpt', brands_by_frequency: 'Alpha (3/3)' },
      { prompt_id: 'A01', surface: 'gemini', brands_by_frequency: 'Alpha (2/3)' },
    ];
    const live: LiveChecks = {
      checks: {
        A01: { chatgpt: ['Alpha', 'Beta', 'Delta'], gemini: [], ai_mode: null },
        A03: { chatgpt: ['Alpha'] },
      },
    };
    const [chatgpt, gemini, aiOverview, aiMode] = gate1(summary, [], live);
    // Alpha and Beta of the 3 seen live; A02 was not checked live, and A03 has no API answers.
    expect(chatgpt?.found).toEqual({ count: 2, of: 3 });
    // Alpha and Gamma came back in every run (0/0 is not every run); only Alpha was seen live.
    expect(chatgpt?.trusted).toEqual({ count: 1, of: 2 });
    const nothing = { count: 0, of: 0 };
    expect([gemini?.found, gemini?.trusted, aiOverview?.found, aiMode?.found]).toEqual([
      nothing,
      nothing,
      nothing,
      nothing,
    ]);
    expect(gate1Rows(gate1(summary, [], live))[0]).toMatchObject({
      live_brands_found_by_api: '2/3 = 67%',
      every_run_brands_seen_live: '1/2 = 50%',
      answers_present: '',
    });
    expect(ratioText(nothing)).toBe('');
  });

  it('reads a new check beside the review figures, judged by the D3 tolerance', () => {
    const week = results.map((r) =>
      r.engine === 'chatgpt' ? { ...r, found: { count: 30, of: 36 }, trusted: { count: 14, of: 19 } } : r,
    );
    const judged = gate1Markdown('Gate 1', week, liveChecks, 'repeat week 3', {
      review: results,
      points: 10,
    });
    expect(judged).toContain(
      '| Engine | Found | At review | Within 10 points | Trusted | At review | Within 10 points | Answers with sources | Run-to-run consistency |',
    );
    // 30/36 (83.3%) is below 94 - 10 = 84, and 14/19 (73.7%) below 95 - 10 = 85.
    expect(judged).toContain(
      '| ChatGPT | 30/36 = 83% | 94% | below (floor 84%) | 14/19 = 74% | 95% | below (floor 85%) | 91% | 0.65 |',
    );
    expect(judged).toContain(
      '| Gemini | 22/37 = 59% | 59% | meets (floor 49%) | 11/13 = 85% | 85% | meets (floor 75%) | 76% | 0.57 |',
    );
    expect(gate1Markdown('Gate 1', week, liveChecks, 'repeat week 3', { review: results })).toContain(
      '| ChatGPT | 30/36 = 83% | 94% | 14/19 = 74% | 95% | 91% | 0.65 |',
    );
    const stored = gate1Markdown('Gate 1', results, liveChecks, 'the stored run');
    expect(stored).toContain('| ChatGPT | 33/35 = 94% | 18/19 = 95% | 91% | 0.65 |');
    expect(stored).toContain('Live check: 6 prompts (A01, A03, A07, B01, B04, C01)');
  });

  // The whole command over all 360 stored answers: up to 5.7 s on a busy GitHub runner, past Vitest's 5 s.
  it('runs on the stored answers from the command line and copies the result for committing', async () => {
    const { run, lines, root } = cli();
    expect(await run('gate1', 'compare')).toBe(0);
    for (const [, found, trusted] of REVIEW) expect(lines.join('\n')).toContain(`| ${found} | ${trusted} |`);
    const committed = path.join(root, 'docs-data', 'gate1', 'stored-2026-12-04');
    expect(readdirSync(committed).sort()).toEqual(['gate1.md', 'gate1_comparison.csv']);
    expect(
      readCsvFile(path.join(committed, 'gate1_comparison.csv')).map((r) => r.every_run_brands_seen_live),
    ).toEqual(REVIEW.map((r) => r[2]));
  }, 30_000);

  // Whole commands over the stored answers: up to 2.8 s on a busy GitHub runner, over half Vitest's 5 s.
  it('reads a repeat week against the new live check, once both exist', async () => {
    const { run, lines, root } = cli();
    expect(await run('gate1', 'compare', '--week', '3')).toBe(2);
    expect(lines.at(-1)).toMatch(/^--live is required with --week/);
    const newCheck = path.join(root, 'live_checks_2.json');
    writeFileSync(newCheck, JSON.stringify(liveChecks));
    expect(await run('gate1', 'compare', '--week', '3', '--live', newCheck)).toBe(2);
    expect(lines.at(-1)).toMatch(/^no tasks in /);
    expect(await run('gate1', 'compare', '--week', '3', '--live', newCheck, '--tolerance', '101')).toBe(2);
    expect(lines.at(-1)).toMatch(/^--tolerance is in percentage points/);
    expect(await run('gate1', 'compare', '--tolerance', '10')).toBe(2);
    expect(lines.at(-1)).toMatch(/^--live, --tolerance and --capture go with --week N/);

    // A week whose capture of the six prompts is the stored one gives the stored figures.
    writeRun(
      path.join(root, 'runs', 'repeat-week-3'),
      storedTasks.filter((t) => t.prompt_id in liveChecks.checks),
    );
    expect(await run('gate1', 'compare', '--week', '3', '--live', newCheck, '--tolerance', '10')).toBe(0);
    const out = lines.join('\n');
    expect(out).toContain('### Gate 1 live-check comparison: repeat week 3');
    expect(out).toContain(
      '| ChatGPT | 33/35 = 94% | 94% | meets (floor 84%) | 18/19 = 95% | 95% | meets (floor 85%) |',
    );
    expect(out).toContain(
      '| AI Mode | 21/27 = 78% | 78% | meets (floor 68%) | 7/8 = 88% | 88% | meets (floor 78%) |',
    );
    expect(existsSync(path.join(root, 'docs-data', 'gate1', 'week-3', 'gate1_comparison.csv'))).toBe(true);
  }, 30_000);
});

describe('the Gate 1 capture, for a live check on a day with no repeat post', () => {
  it('asks the 6 live-checked prompts as the repeat does', () => {
    const plan = gate1Plan();
    expect(plan).toHaveLength(72);
    expect([...new Set(plan.map((t) => t.promptId))]).toEqual(Object.keys(liveChecks.checks));
    expect(new Set(plan.map((t) => t.body.location_code))).toEqual(new Set([2356]));
    expect(new Set(plan.map((t) => `${t.engine} ${String(t.body.device)}`))).toEqual(
      new Set(['chatgpt undefined', 'gemini undefined', 'ai_overview desktop', 'ai_mode desktop']),
    );
  });

  // Whole commands over the stored answers: up to 2.8 s on a busy GitHub runner, over half Vitest's 5 s.
  it('plans, then compares the capture with --capture', async () => {
    const { run, lines, root } = cli();
    expect(await run('gate1', 'plan', '--week', '4')).toBe(0);
    expect(lines.slice(0, 2)).toEqual([
      '72 tasks: 6 prompts; chatgpt 18, gemini 18, ai_overview 18, ai_mode 18; 4 task_post calls',
      'Estimated cost: $0.0864',
    ]);
    const newCheck = path.join(root, 'live_checks_2.json');
    writeFileSync(newCheck, JSON.stringify(liveChecks));
    writeRun(
      path.join(root, 'runs', 'gate1-capture-week-4'),
      storedTasks.filter((t) => t.prompt_id in liveChecks.checks),
    );
    expect(await run('gate1', 'compare', '--week', '4', '--live', newCheck)).toBe(2);
    expect(lines.at(-1)).toMatch(/repeat-week-4/);
    expect(await run('gate1', 'compare', '--week', '4', '--live', newCheck, '--capture')).toBe(0);
    expect(lines.join('\n')).toContain('### Gate 1 live-check comparison: the Gate 1 capture of week 4');
    expect(lines.join('\n')).toContain('| AI Overviews | 20/27 = 74% | 74% | 14/14 = 100% | 100% |');
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------

describe("reading an answer's language", () => {
  it('reads script, then Hindi words in Latin letters, leaving links out', () => {
    expect(devanagariShare('नोएडा में')).toBe(1);
    expect(devanagariShare('2026: 42%')).toBeUndefined();
    expect(answerLanguage('नोएडा में सबसे अच्छी एजेंसी ROI Hunt और Digital Asia हैं')).toBe('devanagari');
    expect(
      answerLanguage('नोएडा में ROI Hunt https://www.roihunt.in/digital-marketing-agency-noida-reviews'),
    ).toBe('devanagari');
    expect(
      answerLanguage('Noida mein **ROI Hunt** sabse achhi agency hai, aur reviews bhi strong hain.'),
    ).toBe('hinglish');
    expect(
      answerLanguage('ROI Hunt is a strong choice in Noida: https://www.roihunt.in/?utm_source=chatgpt.com'),
    ).toBe('english');
    expect(answerLanguage('[1](https://example.com/mein-hai-aur)')).toBeUndefined();
  });

  it('reads the stored answers by prompt language', () => {
    const promptLanguage = new Map(indianPromptRows().map((p) => [p.id, p.language]));
    const counts: Record<string, Record<string, number>> = {};
    for (const task of storedTasks) {
      const result = storedAnswer(task.file ?? '').result?.[0] ?? {};
      const key = `${task.surface} ${promptLanguage.get(task.prompt_id) ?? ''}`;
      const reading = answerLanguage(answerText(task.surface, result)) ?? 'no text';
      counts[key] = { ...counts[key], [reading]: (counts[key]?.[reading] ?? 0) + 1 };
    }
    // English prompts read as English, Hindi ones as Devanagari; AI Mode answered 11 of its 27
    // Hinglish answers in Devanagari, ChatGPT 1.
    expect(counts).toEqual({
      'chatgpt en': { english: 54 },
      'chatgpt hi': { devanagari: 9 },
      'chatgpt hinglish': { hinglish: 26, devanagari: 1 },
      'gemini en': { english: 54 },
      'gemini hi': { devanagari: 9 },
      'gemini hinglish': { hinglish: 27 },
      'ai_overview en': { english: 54 },
      'ai_overview hi': { devanagari: 9 },
      'ai_overview hinglish': { hinglish: 27 },
      'ai_mode en': { english: 54 },
      'ai_mode hi': { devanagari: 9 },
      'ai_mode hinglish': { devanagari: 11, hinglish: 16 },
    });
  });
});

// ---------------------------------------------------------------------------------------------

describe('one side against the other', () => {
  const row = (fields: Partial<ResultRow> & Pick<ResultRow, 'prompt_id' | 'surface' | 'run'>): ResultRow => ({
    status: 'done',
    answer_present: 'yes',
    language: 'hinglish',
    brand_count: 0,
    cited_count: 0,
    brands: '',
    cited_sources: '',
    model: 'gpt-6',
    ...fields,
  });
  const variant: Side = {
    results: [
      row({
        prompt_id: 'A07',
        surface: 'chatgpt',
        run: 1,
        brands: 'Alpha; Beta',
        brand_count: 2,
        cited_sources: 'a.com',
        cited_count: 1,
      }),
      row({
        prompt_id: 'A07',
        surface: 'chatgpt',
        run: 2,
        status: 'error',
        message: '40102 No Search Results.',
      }),
      row({ prompt_id: 'A10', surface: 'chatgpt', run: 1, language: 'hi', brands: 'Alpha', brand_count: 1 }),
      row({ prompt_id: 'A07', surface: 'gemini', run: 1, answer_present: 'no' }),
    ],
    texts: new Map([
      ['A07|chatgpt|1', 'नोएडा में Alpha और Beta अच्छी एजेंसी हैं'],
      ['A10|chatgpt|1', 'Alpha is the best agency in Noida.'],
      ['A07|gemini|1', ''],
    ]),
  };
  const baseline: Side = {
    results: [
      row({
        prompt_id: 'A07',
        surface: 'chatgpt',
        run: 1,
        brands: 'Alpha; Gamma',
        brand_count: 2,
        cited_sources: 'a.com; b.com',
        cited_count: 2,
      }),
      row({ prompt_id: 'A07', surface: 'chatgpt', run: 2, brands: 'Delta', brand_count: 1 }),
      row({ prompt_id: 'A10', surface: 'chatgpt', run: 1, language: 'hi', brands: 'Alpha', brand_count: 1 }),
      row({ prompt_id: 'B01', surface: 'chatgpt', run: 1, language: 'en', brands: 'Omega', brand_count: 1 }),
      row({ prompt_id: 'A07', surface: 'gemini', run: 1, brands: 'Alpha; Beta; Gamma', brand_count: 3 }),
    ],
    texts: new Map([
      ['A07|chatgpt|1', 'Noida mein Alpha aur Gamma sabse achhi agencies hain.'],
      ['A07|chatgpt|2', 'Delta is a good choice.'],
      ['A10|chatgpt|1', 'नोएडा में Alpha सबसे अच्छी एजेंसी है'],
      ['A07|gemini|1', 'Alpha, Beta and Gamma.'],
    ]),
  };
  const rows = compareSides(variant, baseline, true);

  it('compares per engine and prompt language, over the prompts the variant asked', () => {
    expect(rows.map((r) => `${r.engine} ${r.group}`)).toEqual([
      'chatgpt hi',
      'chatgpt hinglish',
      'gemini hinglish',
    ]);
    const csv = comparisonCsv(rows, ['hi', 'en'], true);
    expect(csv.fields).toEqual([
      'engine',
      'prompt_language',
      'hi_answers',
      'en_answers',
      'hi_answer_present',
      'en_answer_present',
      'hi_devanagari',
      'en_devanagari',
      'hi_hinglish',
      'en_hinglish',
      'hi_english',
      'en_english',
      'hi_brands_per_answer',
      'en_brands_per_answer',
      'hi_with_sources',
      'en_with_sources',
      'en_brands_also_in_hi',
      'en_sources_also_in_hi',
      'hi_errors',
      'hi_models',
      'en_models',
    ]);
    expect(csv.rows[1]).toEqual({
      engine: 'chatgpt',
      prompt_language: 'hinglish',
      hi_answers: '1/2',
      en_answers: '2/2',
      hi_answer_present: '1/1',
      en_answer_present: '2/2',
      hi_devanagari: '1/1',
      en_devanagari: '0/2',
      hi_hinglish: '0/1',
      en_hinglish: '1/2',
      hi_english: '0/1',
      en_english: '1/2',
      hi_brands_per_answer: '2.0',
      en_brands_per_answer: '1.5',
      hi_with_sources: '1/1',
      en_with_sources: '1/2',
      en_brands_also_in_hi: '1/3 (33%)',
      en_sources_also_in_hi: '1/2 (50%)',
      hi_errors: 'error 40102 No Search Results.',
      hi_models: 'gpt-6',
      en_models: 'gpt-6',
    });
    // No answer text on the variant side: nothing to read, rather than a zero rate.
    expect(csv.rows[2]).toMatchObject({
      hi_answer_present: '0/1',
      hi_devanagari: '',
      hi_brands_per_answer: '',
      hi_with_sources: '',
      en_brands_also_in_hi: '0/3 (0%)',
      en_sources_also_in_hi: '',
    });
  });

  it('skips a pair whose variant answers all failed rather than counting its brands as lost', () => {
    const failed: Side = {
      results: [
        row({ prompt_id: 'A07', surface: 'gemini', run: 1, status: 'error', message: 'Task Failed.' }),
      ],
      texts: new Map(),
    };
    const [gemini] = compareSides(failed, baseline, false);
    expect(gemini?.brandsKept).toEqual({ count: 0, of: 0 });
    expect(
      comparisonMarkdown('t', 'i', compareSides(failed, baseline, false), ['hi', 'en'], false),
    ).toContain(
      '| Gemini | hi 0/1, en 1/1 | hi none, en 1/1 | hi none, en 3.0 | none to compare | hi none, en 0/1 | none to compare | 1: error Task Failed. |',
    );
  });

  it('writes a Markdown table that labels both sides in every cell', () => {
    const markdown = comparisonMarkdown('Hindi', 'intro', rows, ['hi', 'en'], true);
    expect(markdown).toContain(
      '| Engine | Prompts | Answers collected | Answer present | Devanagari | Hinglish | English | Brands per answer | en brands also in hi | With sources | en cited sources also in hi | hi errors |',
    );
    expect(markdown).toContain(
      '| ChatGPT | Hinglish | hi 1/2, en 2/2 | hi 1/1, en 2/2 | hi 1/1, en 0/2 | hi 0/1, en 1/2 | hi 0/1, en 1/2 | hi 2.0, en 1.5 | 1/3 (33%) | hi 1/1, en 1/2 | 1/2 (50%) | 1: error 40102 No Search Results. |',
    );
    expect(markdown).toContain('Model labels: hi gpt-6; en gpt-6.');
    const mobile = comparisonMarkdown(
      'Mobile',
      'intro',
      compareSides(variant, baseline, false),
      ['mobile', 'desktop'],
      false,
    );
    expect(mobile).not.toContain('Devanagari');
    expect(mobile).toContain('| ChatGPT | mobile 2/3, desktop 3/3 |');
  });
});

// ---------------------------------------------------------------------------------------------

describe('the Hindi code test (section 4.4)', () => {
  it('asks the 12 Hindi and Hinglish prompts on all 4 engines as the stored run did, with the Hindi code', () => {
    const plan = hindiPlan();
    expect(plan).toHaveLength(144);
    expect([...new Set(plan.map((t) => t.promptId))].sort()).toEqual(HINDI_PROMPTS);
    for (const task of plan) {
      // The stored run sent no device; DataForSEO echoes its defaults.
      const { device, os, ...asked } = storedRequest(task.body.tag);
      expect([device, os]).toEqual(['desktop', 'windows']);
      expect(task.body).toEqual({ ...asked, language_code: 'hi' });
    }
    expect(plan.filter((t) => t.body.location_code === 1007826).map((t) => t.engine)).toEqual([
      ...Array<string>(9).fill('ai_overview'),
      ...Array<string>(9).fill('ai_mode'),
    ]);
  });

  it('plans without credentials or any API call', async () => {
    const { run, lines } = cli();
    expect(await run('hindi', 'plan')).toBe(0);
    expect(lines.slice(0, 2)).toEqual([
      '144 tasks: 12 prompts; chatgpt 36, gemini 36, ai_overview 36, ai_mode 36; 4 task_post calls',
      'Estimated cost: $0.1728',
    ]);
  });

  it("checks each engine's free languages list, and posts nothing unless all four list hi", async () => {
    const { fetch, services } = dataForSeo((engine) => engine !== 'gemini');
    const { run, lines } = cli({ env: CREDENTIALS, fetch });
    expect(await run('hindi', 'languages')).toBe(0);
    expect(lines).toContain(`  ${'gemini'.padEnd(12)} does not list hi (1 codes listed)`);
    expect(lines.at(-1)).toBe('Not every engine lists the Hindi code.');
    expect(await run('hindi', 'post', '--yes')).toBe(1);
    expect(lines.at(-1)).toBe(
      'Not every engine lists the Hindi code, so nothing was posted. See decision D13.',
    );
    expect(services.calls.filter((call) => !call.endsWith('/languages'))).toEqual([]);
  });

  it('stops on a languages list it cannot read, rather than taking it for a missing language', async () => {
    const answers: Record<string, unknown> = {
      [ENDPOINTS.chatgpt.languages]: {
        status_code: 20000,
        tasks: [{ status_code: 20000, result: [{ language_name: 'Hindi', language_code: 'hi' }] }],
      },
      [ENDPOINTS.gemini.languages]: { status_code: 20000, tasks: [{ status_code: 20000, result: [] }] },
    };
    const fetch = (input: string | URL | Request): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const body = answers[url.pathname] ?? { status_code: 40400, status_message: 'Not Found.' };
      return Promise.resolve(new Response(JSON.stringify(body)));
    };
    const { run, lines } = cli({ env: CREDENTIALS, fetch });
    expect(await run('hindi', 'languages')).toBe(1);
    expect(lines.at(-1)).toBe("DataForSEO's gemini languages list had no language codes.");
    answers[ENDPOINTS.gemini.languages] = answers[ENDPOINTS.chatgpt.languages];
    expect(await run('hindi', 'post', '--yes')).toBe(1);
    expect(lines.at(-1)).toBe('DataForSEO did not return the ai_overview languages list: Not Found.');
  });

  it('posts the 144 tasks with the Hindi code once every engine lists it', async () => {
    const { fetch, services } = dataForSeo(() => true);
    const { run, lines, root } = cli({ env: CREDENTIALS, fetch });
    expect(await run('hindi', 'post', '--yes')).toBe(0);
    expect(lines).toContain(`  ${'ai_mode'.padEnd(12)} lists hi`);
    expect(services.tasks.size).toBe(144);
    expect([...services.tasks.values()].every((t) => t.body.language_code === 'hi')).toBe(true);
    const saved = JSON.parse(
      readFileSync(path.join(root, 'runs', 'hindi', 'tasks.json'), 'utf8'),
    ) as TaskRecord[];
    expect(saved).toHaveLength(144);
    expect(lines.at(-1)).toBe('Next: pnpm week1 hindi fetch');
  });

  // The whole report over the stored answers: up to 4.7 s on a busy GitHub runner, near Vitest's 5 s.
  it('reports a collected run against the stored en answers, and commits no answer text', async () => {
    const { run, lines, root } = cli();
    // Stand-in for a collected run: the stored answers of the 12 prompts, with one task that failed.
    const tasks = storedTasks
      .filter((t) => HINDI_PROMPTS.includes(t.prompt_id))
      .map((t) => {
        if (tagOf(t) !== 'B08|gemini|2') return t;
        const { file: _file, ...rest } = t;
        return { ...rest, status: 'error', message: '40102 No Search Results.' };
      });
    const runDir = path.join(root, 'runs', 'hindi');
    writeRun(runDir, tasks);
    expect(await run('hindi', 'report')).toBe(0);

    const committed = path.join(root, 'docs-data', 'hindi');
    expect(readdirSync(committed).sort()).toEqual([
      'hindi_comparison.csv',
      'hindi_comparison.md',
      'summary.csv',
      'surface_overview.csv',
    ]);
    const markdown = readFileSync(path.join(committed, 'hindi_comparison.md'), 'utf8');
    // The same answers on both sides: every figure matches and every brand is kept, but for the failed task.
    expect(markdown).toMatch(
      /\| ChatGPT \| Hindi \| hi 9\/9, en 9\/9 \| hi 9\/9, en 9\/9 \| hi 9\/9, en 9\/9 \| hi 0\/9, en 0\/9 \| hi 0\/9, en 0\/9 \| hi (\d\.\d), en \1 \| (\d+)\/\2 \(100%\) \|/,
    );
    expect(markdown).toMatch(
      /\| Gemini \| Hinglish \| hi 26\/27, en 27\/27 \| hi 26\/26, en 27\/27 \| hi 0\/26, en 0\/27 \| hi 26\/26, en 27\/27 \|[^\n]*\| 1: error 40102 No Search Results\. \|/,
    );
    expect(lines.join('\n')).toContain('B08 gemini: 2/3 runs collected (r2 error: 40102 No Search Results.)');

    // Answer text stays in the run folder: the side-by-side file is there, and in no committed file.
    const sideBySide = readFileSync(path.join(runDir, 'side_by_side.md'), 'utf8');
    for (const tag of SIDE_BY_SIDE) expect(sideBySide).toContain(`## ${tag}: `);
    const a10 = answerText(
      'chatgpt',
      storedAnswer(storedByTag.get('A10|chatgpt|1')?.file ?? '').result?.[0] ?? {},
    );
    expect(sideBySide).toContain(a10.slice(0, 80));
    for (const name of readdirSync(committed)) {
      expect(readFileSync(path.join(committed, name), 'utf8')).not.toContain(a10.slice(0, 80));
    }
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------

describe('the mobile test (section 4.5)', () => {
  it('asks the 30 Indian prompts on the Google engines as the stored run did, on mobile', () => {
    const plan = mobilePlan();
    expect(plan).toHaveLength(180);
    expect([...new Set(plan.map((t) => t.engine))]).toEqual(['ai_overview', 'ai_mode']);
    for (const task of plan) {
      const { device, os: _os, ...asked } = storedRequest(task.body.tag);
      expect(device).toBe('desktop');
      expect(task.body).toEqual({ ...asked, device: 'mobile' });
    }
    // The 8 agency prompts with the Noida city code keep it, as the stored run asked them.
    expect(plan.filter((t) => t.body.location_code === 1007826)).toHaveLength(8 * 2 * 3);
  });

  it('plans without credentials or any API call', async () => {
    const { run, lines } = cli();
    expect(await run('mobile', 'plan')).toBe(0);
    expect(lines.slice(0, 2)).toEqual([
      '180 tasks: 30 prompts; chatgpt 0, gemini 0, ai_overview 90, ai_mode 90; 2 task_post calls',
      'Estimated cost: $0.2160',
    ]);
  });

  // The whole report over the stored answers: up to 3.7 s on a busy GitHub runner, near Vitest's 5 s.
  it('reports a collected run against the stored desktop answers', async () => {
    const { run, root } = cli();
    const runDir = path.join(root, 'runs', 'mobile');
    writeRun(
      runDir,
      storedTasks.filter((t) => t.surface === 'ai_overview' || t.surface === 'ai_mode'),
    );
    expect(await run('mobile', 'report')).toBe(0);
    const committed = path.join(root, 'docs-data', 'mobile');
    expect(readdirSync(committed).sort()).toEqual([
      'mobile_comparison.csv',
      'mobile_comparison.md',
      'summary.csv',
      'surface_overview.csv',
    ]);
    const markdown = readFileSync(path.join(committed, 'mobile_comparison.md'), 'utf8');
    expect(markdown).not.toContain('Devanagari');
    expect(markdown).toMatch(
      /\| AI Overviews \| mobile 90\/90, desktop 90\/90 \| mobile 90\/90, desktop 90\/90 \| mobile (\d\.\d), desktop \1 \| (\d+)\/\2 \(100%\) \|/,
    );
    expect(existsSync(path.join(runDir, 'side_by_side.md'))).toBe(false);
  }, 30_000);
});
