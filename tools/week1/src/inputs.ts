/**
 * The step 02 prompt and brand files. The 30 Indian prompts and their brands are the stored
 * fixtures; the US and UK prompts and brands are in tools/week1/data/ (approved on 14 Dec 2026).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCsvRecords } from '@cq/fixture-tools';
import { marketPrompts, type MarketPrompt } from './plan';
import type { BrandRow, PromptRow } from './report';
import { REPO_ROOT } from './runs';

export const FIXTURE_DIR = path.join(REPO_ROOT, 'fixtures/dataforseo-2026-12-04');
export const DATA_DIR = path.join(REPO_ROOT, 'tools/week1/data');

export function readCsvFile(file: string): Record<string, string>[] {
  return parseCsvRecords(readFileSync(file, 'utf8'));
}

/** The 30 Indian prompts of the original test (A, B and C). */
export const indianPromptRows = (): PromptRow[] => readCsvFile(path.join(FIXTURE_DIR, 'prompts.csv'));

/** The 10 US and 10 UK prompts (D to G). */
export const usUkPromptRows = (): PromptRow[] => readCsvFile(path.join(DATA_DIR, 'prompts_us_uk.csv'));

/** The 25 audit questions of the timing test (section 4.3, approved on 14 Dec 2026), with their intent. */
export const auditQuestionRows = (): PromptRow[] => readCsvFile(path.join(DATA_DIR, 'audit_questions.csv'));

/** Every brand list: the Indian categories from the fixtures, then the US and UK categories. */
export const brandRows = (): BrandRow[] => [
  ...readCsvFile(path.join(FIXTURE_DIR, 'brands.csv')),
  ...readCsvFile(path.join(DATA_DIR, 'brands_us_uk.csv')),
];

/**
 * The 50 prompts of the 4-week repeat (step 02 section 4.1): the Indian prompts asked in India,
 * the US and UK prompts in the market of their location code.
 */
export function repeatPrompts(): MarketPrompt[] {
  return [...marketPrompts(indianPromptRows(), 'IN'), ...marketPrompts(usUkPromptRows())];
}
