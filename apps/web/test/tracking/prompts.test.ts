import { type MetricRow } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  PAUSED,
  QUEUED,
  latestCheckOf,
  promptCells,
  promptsCsv,
  sensitivityNotice,
} from '../../lib/tracking/prompts';
import { CORVANA, LAST_WEEK, rate, row, state } from './rows';

/*
 * The prompt table's cells, banner and CSV (step 08 sections 4.3, 4.5 and 5; F2-05, F2-12; SP-33,
 * SP-35), from the metric layer's prompt rows.
 */

const PROMPT = 'a1000000-0000-4000-8000-000000000001';
const client = { id: CORVANA, name: 'Corvana' };
const brands = [
  { key: 'corvana', brand_id: CORVANA, name: 'Corvana', role: 'client', k: 2, average_position: 3 },
  { key: 'pipeloop', brand_id: 'x', name: 'PipeLoop', role: 'rival', k: 3, average_position: 1 },
];

const promptRow = (
  check: string,
  checkedOn: string,
  metric: MetricRow['metric'],
  result: MetricRow['result'],
  extra: Partial<MetricRow> = {},
): MetricRow =>
  row(metric, result, {
    grain: 'prompt',
    check_id: check,
    checked_on: checkedOn,
    prompt_id: PROMPT,
    ...extra,
  });

/** Section 5's "best CRM for small business in India": 2, 0, 3 and 1 of 3. */
function bestCrm(check = 'c2', checkedOn = '2026-12-01'): MetricRow[] {
  const counts = { chatgpt: 2, gemini: 0, ai_overview: 3, ai_mode: 1 } as const;
  return Object.entries(counts).flatMap(([engine, named]) => [
    promptRow(check, checkedOn, 'mention_rate', rate(named, 3), { engine: engine as MetricRow['engine'] }),
    promptRow(check, checkedOn, 'cell', rate(3, 1), {
      engine: engine as MetricRow['engine'],
      brand_id: null,
      detail: {
        runs: 3,
        brands,
        winners: named === 3 ? ['corvana'] : ['pipeloop'],
        client_label: named === 3 ? 'strong' : named > 0 ? 'weak' : 'missing',
      },
    }),
  ]);
}

describe('the latest check of a prompt version', () => {
  it('is the newest by day, then by id, among its prompt rows', () => {
    const rows = [
      ...bestCrm('c1', '2026-11-24').map((r) => ({ ...r, week: LAST_WEEK })),
      ...bestCrm('c2', '2026-12-01'),
      promptRow('c3', '2026-12-01', 'coverage', rate(3, 3), { prompt_id: 'other', brand_id: null }),
    ];
    expect(latestCheckOf(rows, PROMPT)).toEqual({ checkId: 'c2', checkedOn: '2026-12-01' });
    expect(latestCheckOf(rows, 'none')).toBeNull();
  });
});

describe('the prompt table’s cells (F2-12, section 4.5)', () => {
  it('shows “k of n” per engine with the client’s label and the winner, from the latest check', () => {
    const rows = [...bestCrm('c1', '2026-11-24').map((r) => ({ ...r, week: LAST_WEEK })), ...bestCrm()];
    const cells = promptCells(rows, { id: PROMPT, status: 'active' }, client);
    expect(cells.map((cell) => cell.text)).toEqual(['2 of 3', '0 of 3', '3 of 3', '1 of 3']);
    expect(cells.map((cell) => cell.label)).toEqual(['weak', 'missing', 'strong', 'weak']);
    expect(cells[0]).toMatchObject({
      engine: 'chatgpt',
      named: 2,
      runs: 3,
      checkId: 'c2',
      checkedOn: '2026-12-01',
      title: 'Corvana named in 2 of 3 runs. Winner: PipeLoop.',
    });
    expect(cells[2]?.title).toBe('Corvana named in 3 of 3 runs. Winner: Corvana.');
  });

  it('says why a cell has no count: no AI Overview, not enough runs, an engine not checked (SP-35)', () => {
    const rows = [
      promptRow('c2', '2026-12-01', 'mention_rate', state('not_enough_runs'), { engine: 'chatgpt' }),
      promptRow('c2', '2026-12-01', 'mention_rate', rate(1, 2, { runs: 2 }), { engine: 'gemini' }),
      promptRow('c2', '2026-12-01', 'mention_rate', state('no_ai_overview'), { engine: 'ai_overview' }),
    ];
    const cells = promptCells(rows, { id: PROMPT, status: 'active' }, client);
    expect(cells.map((cell) => cell.text)).toEqual([
      'Not enough runs',
      '1 of 2',
      'No AI Overview',
      'Not checked',
    ]);
    expect(cells[1]).toMatchObject({
      named: 1,
      runs: 2,
      label: null,
      title: 'Corvana named in 1 of 2 runs. Nobody wins.',
    });
    expect(cells[0]).toMatchObject({ named: null, checkId: 'c2' });
  });

  it('reads “Queued” before a prompt’s first check, and “Paused” for a paused one', () => {
    expect(promptCells([], { id: PROMPT, status: 'active' }, client).map((cell) => cell.text)).toEqual([
      QUEUED,
      QUEUED,
      QUEUED,
      QUEUED,
    ]);
    expect(promptCells([], { id: PROMPT, status: 'paused' }, client)[0]).toMatchObject({
      text: PAUSED,
      checkId: null,
    });
  });
});

describe('the sensitivity banner (F2-05, section 4.3)', () => {
  it('gives 11.4 points at 25 non-branded prompts, with the daily runs the plan allows', () => {
    expect(sensitivityNotice(25, { limit: 30, used: 4 })).toEqual({
      warn: false,
      title: 'Smallest change these prompts can detect: about 11.4 points.',
      body: 'Branded prompts are reported apart and don’t count here. Daily runs: 4 of 30 priority prompts.',
    });
    expect(sensitivityNotice(30, { limit: 0, used: 0 }).body).toBe(
      'Branded prompts are reported apart and don’t count here. Daily runs for priority prompts come with Agency Growth.',
    );
  });

  it('warns below 25 and says how many to add (24 → 11.7 points)', () => {
    expect(sensitivityNotice(24, { limit: 0, used: 0 })).toEqual({
      warn: true,
      title: 'Smallest change these prompts can detect: about 11.7 points.',
      body: 'Fewer than 25 non-branded prompts: a client’s numbers rest only on its own prompts, so moves under this read as normal swing. Add 1 to reach 11.4 points.',
    });
    expect(sensitivityNotice(0, { limit: 0, used: 0 })).toMatchObject({
      warn: true,
      title: 'No non-branded prompts yet, so no change can be judged.',
    });
    // Every prompt names the client: the headline has nothing to read, so discovery prompts are suggested (F2-20).
    expect(sensitivityNotice(0, { limit: 0, used: 0 }, 3)).toEqual({
      warn: true,
      title: 'No non-branded prompts yet, so no change can be judged.',
      body: 'Every prompt names the client, so the headline numbers have nothing to measure. Add discovery prompts: questions a buyer asks without naming any brand. The branded prompts keep their own panel.',
    });
  });
});

describe('the prompt table’s CSV (SP-33)', () => {
  it('carries the prompts and their counts, never an answer, with formulas defused', () => {
    const cells = promptCells(bestCrm(), { id: PROMPT, status: 'active' }, client);
    const csv = promptsCsv([
      {
        prompt: {
          id: PROMPT,
          text: 'best CRM for small business in India',
          intent: 'discovery',
          language: 'en',
          country: 'IN',
          schedule: 'weekly',
          status: 'active',
          is_branded: false,
          version: 2,
        },
        cells,
      },
      {
        prompt: {
          id: 'b',
          text: '=HYPERLINK("x")',
          intent: 'brand',
          language: 'hinglish',
          country: 'IN',
          schedule: 'daily',
          status: 'paused',
          is_branded: true,
          version: 1,
        },
        cells: promptCells([], { id: 'b', status: 'paused' }, client),
      },
    ]);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'Prompt,Version,Intent,Language,Country,Schedule,Status,Branded,Latest check,ChatGPT,Gemini,AI Overviews,AI Mode',
    );
    expect(lines[1]).toBe(
      'best CRM for small business in India,2,Discovery,English,India,Weekly,Active,No,2026-12-01,2 of 3,0 of 3,3 of 3,1 of 3',
    );
    expect(lines[2]).toBe(
      `"'=HYPERLINK(""x"")",1,Brand,Hinglish,India,Daily,Paused,Yes,,Paused,Paused,Paused,Paused`,
    );
    expect(csv).not.toMatch(/PipeLoop|markdown/);
  });
});
