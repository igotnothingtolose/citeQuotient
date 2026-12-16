import { DATABASE_URL, inRolledBackTransaction, type Tx } from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { extractAnswer } from '../src/extract/extract';
import { NO_MODELS } from '../src/extract/project';
import { computeDue, estimateNoise, METRICS_QUIET_MS, type MetricsDeps } from '../src/metrics/metrics';
import { collectTask } from '../src/pipeline/collect';
import { sweep } from '../src/pipeline/recovery';
import { submitDue } from '../src/pipeline/submit';
import { harness, minutes, quiet, trackedPrompt } from './harness';

// The metrics jobs against the database (step 06 sections 4.4 and 4.6): a tracked prompt's check
// collected end to end with the fake DataForSEO and extracted without a model, then computed once
// its request has been quiet for a minute. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** The jobs' deps, on a clock the test moves, starting from the transaction's own now(). */
async function clock(tx: Tx, start?: Date) {
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  let now = start ?? row!.now;
  const deps: MetricsDeps = { db: tx, now: () => now, log: quiet };
  return {
    deps,
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('metrics-due (section 4.6, criterion 6)', () => {
  it('computes a week once its check has closed and its extractions have been quiet for a minute', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Requests a local database already holds are set aside for this transaction.
      await tx`update public.metric_requests set started_at = now(), finished_at = now() where finished_at is null`;
      const h = harness(tx);
      const p = await trackedPrompt(tx, 'alice');
      await submitDue(h.ctx);
      for (const id of h.fake.posted.keys()) h.fake.ready(id);
      h.at(minutes(16));
      await sweep(h.ctx);
      for (const job of h.collects.splice(0)) await collectTask(h.ctx, job.data);
      const extractDeps = { db: tx, models: NO_MODELS, now: h.ctx.now, log: quiet };
      for (const job of h.extracts.splice(0)) await extractAnswer(extractDeps, job.data);

      const [request] = await tx<{ week: string; reasons: string[] }[]>`
        select to_char(week, 'YYYY-MM-DD') as week, reasons from public.metric_requests
        where project_id = ${p.projectId}`;
      expect(request).toEqual({ week: '2026-12-14', reasons: ['checks', 'extractions'] });

      const { deps, later } = await clock(tx);
      expect(await computeDue(deps)).toEqual({ weeks: 0, rows: 0 });
      later(METRICS_QUIET_MS + 1000);
      const outcome = await computeDue(deps);
      expect(outcome.weeks).toBe(1);
      expect(outcome.rows).toBeGreaterThan(0);

      const grains = await tx<{ grain: string; rows: number }[]>`
        select grain, count(*)::int as rows from public.metric_values
        where project_id = ${p.projectId} group by grain order by grain`;
      expect(grains.map((row) => row.grain)).toEqual(['prompt', 'week']);
      expect(grains.reduce((sum, row) => sum + row.rows, 0)).toBe(outcome.rows);
      const [finished] = await tx<{ rows_written: number; error: string | null; done: boolean }[]>`
        select rows_written, error, finished_at is not null as done from public.metric_requests
        where project_id = ${p.projectId}`;
      expect(finished).toEqual({ rows_written: outcome.rows, error: null, done: true });
      // Nothing is left to do until something changes.
      expect(await computeDue(deps)).toEqual({ weeks: 0, rows: 0 });
    });
  });
});

describe('noise-estimate (section 4.4, criterion 7)', () => {
  it('keeps the defaults until the tracked checks span four weeks', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { deps } = await clock(tx, new Date('2031-06-02T03:00:00Z'));
      expect(await estimateNoise(deps)).toEqual({ stored: 0, weeks: 0, projects: 0 });
      const [stored] = await tx<{ rows: number }[]>`
        select count(*)::int as rows from public.noise_params where estimated_at = '2031-06-02T03:00:00Z'`;
      expect(stored?.rows).toBe(0);
    });
  });
});
