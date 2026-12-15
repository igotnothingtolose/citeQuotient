import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Extraction } from '@cq/extraction';
import { parseCsvRecords } from '@cq/fixture-tools';
import { gate1, type Gate1Result, type LiveChecks } from '@cq/week1/compare';
import type { CsvRow } from '@cq/week1/csv';
import type { StoredAnswer } from './stored';

/*
 * The live-check view (step 05 section 4.6, item 4): "found" and "trusted" against
 * live_checks.json, recomputed with the full extraction by step 02's Gate 1 code, next to the
 * readiness review's figures from `run_test.py`'s simple matcher (summary.csv).
 *
 * The live check detected brands with brands.csv, so only brands.csv's brands are counted here:
 * a brand the model found that is not on the list could never have been "seen live".
 */

export interface LiveData {
  readonly live: LiveChecks;
  /** run_test.py's summary.csv: the simple matcher's brands per prompt and engine. */
  readonly summary: readonly CsvRow[];
  readonly overview: readonly CsvRow[];
}

export function readLiveData(dir: string): LiveData {
  const csv = (file: string) => parseCsvRecords(readFileSync(path.join(dir, file), 'utf8'));
  return {
    live: JSON.parse(readFileSync(path.join(dir, 'live_checks.json'), 'utf8')) as LiveChecks,
    summary: csv('summary.csv'),
    overview: csv('surface_overview.csv'),
  };
}

/**
 * summary.csv's `brands_by_frequency` for extractions: per prompt and engine, each listed brand
 * with the runs naming it, "ROI Hunt (3/3); EZ Rankings (1/3)", as run_test.py writes it.
 */
export function frequencyRows(
  answers: readonly StoredAnswer[],
  extractions: ReadonlyMap<string, Extraction>,
): CsvRow[] {
  const groups = new Map<string, StoredAnswer[]>();
  for (const answer of answers) {
    if (!extractions.has(answer.id)) continue;
    const key = `${answer.promptId} ${answer.engine}`;
    groups.set(key, [...(groups.get(key) ?? []), answer]);
  }
  return [...groups.values()].map((runs) => {
    const counts = new Map<string, number>();
    for (const run of runs) {
      const names = new Set(
        (extractions.get(run.id)?.brands ?? [])
          .filter((brand) => brand.role !== 'unknown')
          .map((brand) => brand.name),
      );
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const first = runs[0];
    return {
      prompt_id: first?.promptId,
      surface: first?.engine,
      brands_by_frequency: [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count]) => `${name} (${count}/${runs.length})`)
        .join('; '),
    };
  });
}

/** Found and trusted per engine for one set of extractions. */
export const liveScores = (
  data: LiveData,
  answers: readonly StoredAnswer[],
  extractions: ReadonlyMap<string, Extraction>,
): Gate1Result[] => gate1(frequencyRows(answers, extractions), [], data.live);

/** The readiness review's own figures: the simple matcher's summary.csv. */
export const reviewScores = (data: LiveData): Gate1Result[] => gate1(data.summary, data.overview, data.live);
