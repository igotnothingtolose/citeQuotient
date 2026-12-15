import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ANSWER_FILE, REPO_ROOT } from '@cq/fixture-tools';
import type { Engine } from '@cq/core';
import type { DfsTask } from '../src';

export const REAL_RAW_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04', 'raw');
export const SANDBOX_RAW_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-sandbox', 'raw');
export const REAL_DIR = path.join(REPO_ROOT, 'fixtures', 'dataforseo-2026-12-04');

export interface FixtureAnswer {
  readonly file: string;
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly task: DfsTask;
}

/** Every `{prompt}_{engine}_r{run}.json` file in a raw folder, parsed. */
export function readFixtureAnswers(dir: string): FixtureAnswer[] {
  return readdirSync(dir)
    .sort()
    .flatMap((file) => {
      const match = ANSWER_FILE.exec(file);
      if (!match) return [];
      const task = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as DfsTask;
      return [{ file, promptId: match[1]!, engine: match[2] as Engine, run: Number(match[3]), task }];
    });
}
