import { MemoryRawStore, type RawStore } from '@cq/adapters';
import { ENGINES } from '@cq/core';
import { openCheck, requestRuns, type RunRequest } from '@cq/db/pipeline';
import { createUser, createWorkspace, fillAudit, fillWorkspace, type Tx } from '@cq/db/testing';
import {
  pingbackUrlFor,
  type CollectJobData,
  type ExtractJobData,
  type NewJob,
  type PipelineContext,
  type RaisedAlert,
} from '../src/pipeline/context';
import { FakeDataForSeo } from './fake-dataforseo';

// What the worker's pipeline tests share: a context with a fake DataForSEO, an in-memory raw store
// and in-memory queues, run inside a test's transaction, and a project tracking one prompt.

export const NOW = new Date('2026-12-15T09:10:00Z');
export const SECRET = 'pingback-secret-'.padEnd(48, 'x');
export const PROMPT = 'best crm for small business in india';
export const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
export const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

export interface Harness {
  readonly ctx: PipelineContext;
  readonly fake: FakeDataForSeo;
  readonly raw: MemoryRawStore;
  readonly submits: NewJob<unknown>[];
  readonly collects: NewJob<CollectJobData>[];
  readonly extracts: NewJob<ExtractJobData>[];
  readonly alerts: RaisedAlert[];
  at(date: Date): void;
}

export function harness(tx: Tx, options: { raw?: RawStore; budgetMicros?: number } = {}): Harness {
  const fake = new FakeDataForSeo();
  const raw = new MemoryRawStore();
  const submits: NewJob<unknown>[] = [];
  const collects: NewJob<CollectJobData>[] = [];
  const extracts: NewJob<ExtractJobData>[] = [];
  const alerts: RaisedAlert[] = [];
  let now = NOW;
  const ctx: PipelineContext = {
    db: tx,
    dataforseo: fake.client(),
    raw: options.raw ?? raw,
    pingbackUrl: pingbackUrlFor('https://pingback.example.com', SECRET),
    secrets: [SECRET],
    enqueue: {
      submit: (jobs) => Promise.resolve(void submits.push(...jobs)),
      collect: (jobs) => Promise.resolve(void collects.push(...jobs)),
      extract: (jobs) => Promise.resolve(void extracts.push(...jobs)),
    },
    notify: (alert) => alerts.push(alert),
    settings: { dailyBudgetMicros: options.budgetMicros ?? 5_000_000_000, balanceAlertMicros: 10_000_000 },
    now: () => now,
    log: quiet,
  };
  return {
    ctx,
    fake,
    raw,
    submits,
    collects,
    extracts,
    alerts,
    at(date) {
      now = date;
    },
  };
}

/** A project tracking PROMPT, with today's check open: 4 engines x 3 runs. */
export async function trackedPrompt(tx: Tx, name: string, queue: 'standard' | 'priority' = 'standard') {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  const checkId = await openCheck(tx, {
    workspaceId: ws.id,
    projectId: rows.projectId,
    promptVersionId: rows.promptId,
    scheduledFor: NOW,
    runsExpected: 12,
  });
  // An audit's runs go to the priority queue (step 10).
  const audit =
    queue === 'priority'
      ? await fillAudit(tx, ws.id, { state: 'collecting', projectId: rows.projectId })
      : null;
  const runs: RunRequest[] = ENGINES.flatMap((engine) =>
    [1, 2, 3].map((runIndex) => ({
      workspaceId: ws.id,
      projectId: rows.projectId,
      promptVersionId: rows.promptId,
      ...(audit ? { auditId: audit.auditId } : { checkId }),
      runIndex,
      queue,
      request: {
        engine,
        prompt_text: PROMPT,
        location_code: 2356,
        language_code: 'en',
        device: 'desktop' as const,
      },
      at: NOW,
    })),
  );
  const linked = await requestRuns(tx, runs, NOW);
  return { workspaceId: ws.id, projectId: rows.projectId, checkId, taskIds: linked.map((run) => run.taskId) };
}
