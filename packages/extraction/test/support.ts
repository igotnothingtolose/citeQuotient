import { readFileSync } from 'node:fs';
import path from 'node:path';
import { adapterFor, type DfsTask, type ParsedAnswer } from '@cq/adapters';
import type { Engine } from '@cq/core';
import { ANSWER_FILE, parseCsvRecords, REPO_ROOT } from '@cq/fixture-tools';
import { readdirSync } from 'node:fs';
import type { TrackedBrand } from '../src';

export const REAL_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04');

export interface StoredAnswer {
  /** `A01_chatgpt_r1` */
  readonly id: string;
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly category: string;
  readonly language: string;
  readonly parsed: ParsedAnswer;
}

/** The 360 stored answers, through the step 04 adapters. */
export function storedAnswers(): StoredAnswer[] {
  const prompts = new Map(
    parseCsvRecords(readFileSync(path.join(REAL_DIR, 'prompts.csv'), 'utf8')).map((row) => [
      row.id ?? '',
      row,
    ]),
  );
  return readdirSync(path.join(REAL_DIR, 'raw'))
    .sort()
    .flatMap((file) => {
      const match = ANSWER_FILE.exec(file);
      if (!match) return [];
      const engine = match[2] as Engine;
      const task = JSON.parse(readFileSync(path.join(REAL_DIR, 'raw', file), 'utf8')) as DfsTask;
      const prompt = prompts.get(match[1] ?? '');
      return [
        {
          id: file.replace(/\.json$/, ''),
          promptId: match[1] ?? '',
          engine,
          run: Number(match[3]),
          category: prompt?.category ?? '',
          language: prompt?.language ?? '',
          parsed: adapterFor('dataforseo', engine).parse(task),
        },
      ];
    });
}

/** brands.csv as tracked brands per category, each brand's id its name (as the eval does). */
export function categoryBrands(): Map<string, TrackedBrand[]> {
  const out = new Map<string, TrackedBrand[]>();
  for (const row of parseCsvRecords(readFileSync(path.join(REAL_DIR, 'brands.csv'), 'utf8'))) {
    const name = (row.brand ?? '').trim();
    const matchCase = (row.match_case ?? '').trim().toLowerCase() === 'yes';
    const aliases = [name, ...(row.aliases ?? '').split('|')]
      .map((alias) => alias.trim())
      .filter((alias) => alias !== '')
      .map((alias) => ({ alias, matchCase }));
    const list = out.get(row.category ?? '') ?? [];
    list.push({ id: name, name, role: 'rival', aliases });
    out.set(row.category ?? '', list);
  }
  return out;
}
