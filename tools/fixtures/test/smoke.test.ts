import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANSWER_FILE, answersPerEngine, ENGINES, parseCsvRecords, REPO_ROOT, type Engine } from '../src';

const SET = path.join(REPO_ROOT, 'fixtures/dataforseo-2026-12-04');
const SANDBOX = path.join(REPO_ROOT, 'fixtures/dataforseo-sandbox');
const GOOGLE: readonly Engine[] = ['ai_overview', 'ai_mode'];

const INDIA = 2356;
const NOIDA = 1007826;

interface RawTask {
  status_code: number;
  result_count: number;
  result: unknown[] | null;
  data: { language_code: string; location_code: number; device?: string };
}

const csv = (file: string) => parseCsvRecords(readFileSync(path.join(SET, file), 'utf8'));
const prompts = csv('prompts.csv');
const overview = csv('surface_overview.csv');
const files = readdirSync(path.join(SET, 'raw')).sort();
const answers = files.map((name) => {
  const match = ANSWER_FILE.exec(name);
  const task = JSON.parse(readFileSync(path.join(SET, 'raw', name), 'utf8')) as RawTask;
  return { name, promptId: match?.[1] ?? '', engine: (match?.[2] ?? '') as Engine, task };
});

describe('stored DataForSEO answers (step 01 section 5)', () => {
  it('reads every raw file: 360 answers, 90 per engine, as surface_overview.csv counts them', () => {
    const perEngine = answersPerEngine(path.join(SET, 'raw'));
    expect(perEngine).toEqual({ chatgpt: 90, gemini: 90, ai_overview: 90, ai_mode: 90 });
    for (const engine of ENGINES) {
      expect(answers.filter((answer) => answer.engine === engine)).toHaveLength(perEngine[engine]);
    }
    expect(answers).toHaveLength(360);
    expect(Object.fromEntries(overview.map((row) => [row.surface, Number(row.collected)]))).toEqual(
      perEngine,
    );
    expect(overview.map((row) => row.failed)).toEqual(['0', '0', '0', '0']);
  });

  it('holds exactly one file per prompt, engine and run: 30 × 4 × 3', () => {
    expect(prompts).toHaveLength(30);
    const expected = prompts.flatMap((prompt) =>
      ENGINES.flatMap((engine) => [1, 2, 3].map((run) => `${prompt.id}_${engine}_r${run}.json`)),
    );
    expect(files).toEqual(expected.sort());
  });

  it('holds only completed tasks with one result each', () => {
    const incomplete = answers.filter(
      ({ task }) => task.status_code !== 20000 || task.result_count !== 1 || task.result?.length !== 1,
    );
    expect(incomplete.map((answer) => answer.name)).toEqual([]);
  });
});

describe('provenance recorded in fixtures/README.md', () => {
  const promptById = new Map(prompts.map((prompt) => [prompt.id, prompt]));

  it('sent every prompt, the 12 Hindi and Hinglish ones included, with language code en', () => {
    expect(prompts.filter((prompt) => prompt.language !== 'en')).toHaveLength(12);
    expect(new Set(answers.map(({ task }) => task.data.language_code))).toEqual(new Set(['en']));
  });

  it('asked ChatGPT and Gemini at India country level', () => {
    const llm = answers.filter(({ engine }) => !GOOGLE.includes(engine));
    expect(new Set(llm.map(({ task }) => task.data.location_code))).toEqual(new Set([INDIA]));
  });

  it('ran Google on desktop, in Noida for A01–A03, A05–A08 and A10 and in India otherwise', () => {
    const google = answers.filter(({ engine }) => GOOGLE.includes(engine));
    expect(new Set(google.map(({ task }) => task.data.device))).toEqual(new Set(['desktop']));
    const noida = [
      ...new Set(google.filter(({ task }) => task.data.location_code === NOIDA).map((a) => a.promptId)),
    ];
    expect(noida.sort()).toEqual(['A01', 'A02', 'A03', 'A05', 'A06', 'A07', 'A08', 'A10']);
    for (const { promptId, task } of google) {
      expect(task.data.location_code).toBe(Number(promptById.get(promptId)?.google_location_code));
    }
  });

  it('was captured on 4 December 2026, by the task log', () => {
    const tasks = JSON.parse(readFileSync(path.join(SET, 'tasks.json'), 'utf8')) as { posted_at: string }[];
    expect(tasks).toHaveLength(360);
    expect(new Set(tasks.map((task) => task.posted_at.slice(0, 10)))).toEqual(new Set(['2026-12-04']));
  });
});

describe('sandbox answers', () => {
  it('mirror the real file names; their content is dummy data, for contract tests only', () => {
    expect(readdirSync(path.join(SANDBOX, 'raw')).sort()).toEqual(files);
  });
});
