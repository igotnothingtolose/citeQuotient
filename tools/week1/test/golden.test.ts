/**
 * The port against `run_test.py report` over the 360 stored answers: the stored results.csv and
 * surface_overview.csv were rebuilt by Python 3.12 byte for byte on 14 Dec 2026, so the port must
 * write the same bytes. summary.csv is compared by content: Python orders tied counts by its
 * randomised string hashing, so two Python runs differ there too.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCsvRecords } from '@cq/fixture-tools';
import { beforeAll, describe, expect, it } from 'vitest';
import { toCsv } from '../src/csv';
import { FIXTURE_DIR, readCsvFile } from '../src/inputs';
import {
  buildReport,
  OVERVIEW_FIELDS,
  RESULT_FIELDS,
  SUMMARY_FIELDS,
  type Report,
  type SavedTask,
  type TaskRecord,
} from '../src/report';

const stored = (name: string) => readFileSync(path.join(FIXTURE_DIR, name), 'utf8');

let report: Report;

beforeAll(() => {
  report = buildReport({
    tasks: JSON.parse(stored('tasks.json')) as TaskRecord[],
    prompts: readCsvFile(path.join(FIXTURE_DIR, 'prompts.csv')),
    brands: readCsvFile(path.join(FIXTURE_DIR, 'brands.csv')),
    readAnswer: (file) => JSON.parse(stored(path.join('raw', file))) as SavedTask,
  });
});

/** "Brand (3/3); Other (1/3)" -> ["Brand (3/3)", "Other (1/3)"]. */
const parts = (value: string | undefined) => (value ?? '').split('; ').filter((part) => part !== '');
const counts = (value: string | undefined) => parts(value).map((part) => /\((\d+)\/\d+\)$/.exec(part)?.[1]);

describe('report over the stored answers (testing against run_test.py)', () => {
  it('writes results.csv byte for byte as run_test.py did', () => {
    expect(report.results).toHaveLength(360);
    expect(toCsv(report.results, RESULT_FIELDS)).toBe(stored('results.csv'));
  });

  it('writes surface_overview.csv byte for byte as run_test.py did', () => {
    expect(toCsv(report.overview, OVERVIEW_FIELDS)).toBe(stored('surface_overview.csv'));
  });

  it('reproduces the overview figures of the readiness review', () => {
    const bySurface = new Map(report.overview.map((row) => [String(row.surface), row]));
    // Sources: ChatGPT 91%, Gemini 76% (the 24% without sources asked about in email 1), AIO 98%, AI Mode 99%.
    expect(bySurface.get('chatgpt')).toMatchObject({
      collected: 90,
      answers_with_sources_pct: '91%',
      cost_usd: '0.1080',
    });
    expect(bySurface.get('gemini')).toMatchObject({ collected: 90, answers_with_sources_pct: '76%' });
    expect(bySurface.get('ai_overview')).toMatchObject({ collected: 90, answers_with_sources_pct: '98%' });
    expect(bySurface.get('ai_mode')).toMatchObject({ collected: 90, answers_with_sources_pct: '99%' });
  });

  it('matches summary.csv in every field, up to the order of tied counts', () => {
    const python = parseCsvRecords(stored('summary.csv'));
    const port = parseCsvRecords(toCsv(report.summary, SUMMARY_FIELDS));
    expect(port).toHaveLength(120);
    expect(port.map((row) => `${row.prompt_id} ${row.surface}`)).toEqual(
      python.map((row) => `${row.prompt_id} ${row.surface}`),
    );
    port.forEach((row, index) => {
      const expected = python[index] ?? {};
      for (const field of [
        'category',
        'language',
        'prompt',
        'runs_ok',
        'answers_present',
        'runs_with_sources',
      ]) {
        expect(row[field], `${row.prompt_id} ${row.surface} ${field}`).toBe(expected[field]);
      }
      expect(row.brand_consistency).toBe(expected.brand_consistency);
      // Every brand with its count; only the order among equal counts may differ.
      expect([...parts(row.brands_by_frequency)].sort()).toEqual(
        [...parts(expected.brands_by_frequency)].sort(),
      );
      expect(counts(row.brands_by_frequency)).toEqual(counts(expected.brands_by_frequency));
      // Top 10 only: the same counts in the same order (which tied item makes the cut may differ).
      for (const field of ['sources_by_frequency', 'names_to_review']) {
        expect(counts(row[field]), `${row.prompt_id} ${row.surface} ${field}`).toEqual(
          counts(expected[field]),
        );
      }
    });
  });

  it('orders tied counts by first appearance, so the same answers always give the same file', () => {
    const again = buildReport({
      tasks: JSON.parse(stored('tasks.json')) as TaskRecord[],
      prompts: readCsvFile(path.join(FIXTURE_DIR, 'prompts.csv')),
      brands: readCsvFile(path.join(FIXTURE_DIR, 'brands.csv')),
      readAnswer: (file) => JSON.parse(stored(path.join('raw', file))) as SavedTask,
    });
    expect(toCsv(again.summary, SUMMARY_FIELDS)).toBe(toCsv(report.summary, SUMMARY_FIELDS));
  });

  it('reports a task that was not collected as a row with its status, never as a zero (SP-35)', () => {
    const failed = buildReport({
      tasks: [
        {
          task_id: 't1',
          prompt_id: 'A01',
          surface: 'gemini',
          run: 1,
          status: 'error',
          message: '40501 Invalid Field',
        },
      ],
      prompts: readCsvFile(path.join(FIXTURE_DIR, 'prompts.csv')),
      brands: [],
      readAnswer: () => {
        throw new Error('not read for a failed task');
      },
    });
    expect(failed.results[0]).toMatchObject({ status: 'error', message: '40501 Invalid Field' });
    expect(failed.results[0]?.brand_count).toBeUndefined();
    expect(failed.summary[0]).toMatchObject({
      runs_ok: '0/1',
      answers_present: '0/0',
      brand_consistency: '',
    });
    expect(failed.overview[0]).toMatchObject({
      collected: 0,
      failed: 1,
      answer_present_pct: '',
      avg_brands_per_answer: '',
    });
  });
});
