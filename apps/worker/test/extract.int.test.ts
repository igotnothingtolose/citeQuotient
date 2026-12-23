import { randomUUID } from 'node:crypto';
import {
  clientLabel,
  metricRowOf,
  storedCellOf,
  storedNewBrandCounts,
  winnerOf,
  type AnswerStatus,
  type Engine,
  type StoredMetricValue,
} from '@cq/core';
import {
  createUser,
  createWorkspace,
  DATABASE_URL,
  fillWorkspace,
  inRolledBackTransaction,
  sha256Hex,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { BATCH_GATHER_MS, extractAnswer, pollBatches, recompute, submitBatch } from '../src/extract/extract';
import { NO_MODELS, type ExtractDeps, type ExtractionModels } from '../src/extract/project';
import { computeDue, METRICS_QUIET_MS } from '../src/metrics/metrics';
import { FakeModel } from './fake-model';
import { quiet } from './harness';

// The extract worker against the database (step 05 sections 4.4 and 4.5), with a fake model: no
// provider is ever called. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const minutes = (n: number) => n * 60_000;

interface Setup {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly promptId: string;
  readonly clientBrandId: string;
  readonly rivalBrandId: string;
  readonly checkId: string;
  readonly runs: Map<Engine, number>;
}

/** A project tracking Corvana (client) and PipeLoop (rival), as step 03's test data sets them. */
async function project(tx: Tx, name: string, schedule: 'weekly' | 'daily' = 'weekly'): Promise<Setup> {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  await tx`update public.prompts set schedule = ${schedule} where id = ${rows.promptId}`;
  const [check] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${ws.id}, ${rows.projectId}, ${rows.promptId}, date_trunc('hour', now()), 12)
    returning id`;
  return { workspaceId: ws.id, ...rows, checkId: check!.id, runs: new Map() };
}

/** A collected answer in the project's check, with the given text and citations. */
async function answer(
  tx: Tx,
  setup: Setup,
  options: {
    engine?: Engine;
    markdown: string;
    urls?: readonly string[];
    /** ChatGPT's own brand list. */
    listed?: readonly string[];
    status?: AnswerStatus;
  },
): Promise<string> {
  const engine = options.engine ?? 'gemini';
  const runIndex = (setup.runs.get(engine) ?? 0) + 1;
  setup.runs.set(engine, runIndex);
  const cacheKey = sha256Hex(randomUUID());
  const citations = (options.urls ?? []).map((url, index) => ({
    url,
    domain: new URL(url).hostname,
    title: null,
    kind: 'website',
    position: index + 1,
  }));
  const [task] = await tx<{ id: string }[]>`
    insert into public.tasks (unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                              location_code, language_code, device, state, posted_at, fetched_at, status_code, cost_micros)
    values (${`${cacheKey}.r${runIndex}.a1`}, ${randomUUID()}, ${engine}, 'standard', ${runIndex}, ${cacheKey},
            'best crm for small business in india', 2356, 'en', 'desktop', 'collected', now(), now(), 20000, 1200)
    returning id`;
  const [row] = await tx<{ id: string }[]>`
    insert into public.answers (task_id, provider, engine, model_label, location_code, language_code, device, captured_at,
                                prompt_text, cache_key, run_index, status, markdown, citations,
                                provider_brand_entities, raw_object_key, raw_bytes, cost_micros)
    values (${task!.id}, 'dataforseo', ${engine}, 'test-model', 2356, 'en', 'desktop', now(),
            'best crm for small business in india', ${cacheKey}, ${runIndex}, ${options.status ?? 'ok'},
            ${options.markdown}, ${tx.json(citations)},
            ${tx.json((options.listed ?? []).map((title) => ({ title })))},
            ${`raw/dataforseo/${engine}/2026/12/15/${randomUUID()}.json`}, 1234, 1200)
    returning id`;
  await tx`
    insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                     cache_key, task_id, answer_id, answered_at)
    values (${setup.workspaceId}, ${setup.projectId}, ${setup.promptId}, ${setup.checkId}, ${engine}, ${runIndex},
            ${cacheKey}, ${task!.id}, ${row!.id}, now())`;
  return row!.id;
}

/** The deps of the extract jobs, on a clock the test moves (from the transaction's own now()). */
async function depsFor(tx: Tx, models: ExtractionModels) {
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  let now = row!.now;
  const deps: ExtractDeps = { db: tx, models, now: () => now, log: quiet };
  return {
    deps,
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const withModel = (model: FakeModel): ExtractionModels => ({
  current: model,
  byProvider: { anthropic: model },
});

async function extraction(tx: Tx, answerId: string, projectId: string) {
  const [row] = await tx<
    {
      status: string;
      llm_model: string | null;
      llm_timing: string | null;
      brands: { name: string; role: string; found_by: string; sentiment: string | null }[];
      new_brands: { name: string }[];
      citations: { site: string; class: string; subtype: string | null; by: string }[];
      llm: { skipped: boolean; failure: string | null; calls: unknown[] };
      llm_queued: boolean;
      batch_id: string | null;
      cost_micros: number;
    }[]
  >`
    select status, llm_model, llm_timing, brands, new_brands, citations, llm, llm_queued, batch_id,
           cost_micros::int as cost_micros
    from public.extractions where answer_id = ${answerId} and project_id = ${projectId}`;
  return row;
}

async function llmUsage(tx: Tx, workspaceId: string) {
  const [row] = await tx<{ events: number; cost: number }[]>`
    select count(*)::int as events, coalesce(sum(cost_micros), 0)::int as cost
    from public.usage_events where workspace_id = ${workspaceId} and kind = 'llm_call'`;
  return row!;
}

describe('extract-answer: real time for daily prompts and audits (F2-19)', () => {
  it('parses a daily answer now, classifies an unseen site once for everyone, and meters every call', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel();
      const { deps } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, {
        markdown: 'PipeLoop is fine, but Corvana suits small teams best.',
        urls: ['https://corvana.com/pricing', 'https://www.crmreviewhub.in/corvana', 'https://pipeloop.com/'],
      });

      const result = await extractAnswer(deps, {
        answerId,
        projectId: alice.projectId,
        workspaceId: alice.workspaceId,
      });
      expect(result).toEqual({ outcome: 'extracted', status: 'complete', timing: 'realtime', calls: 2 });
      const row = await extraction(tx, answerId, alice.projectId);
      expect(row).toMatchObject({
        status: 'complete',
        llm_model: 'claude-haiku-5-5',
        llm_timing: 'realtime',
      });
      expect(row!.brands.map((brand) => [brand.name, brand.role, brand.found_by, brand.sentiment])).toEqual([
        ['PipeLoop', 'rival', 'both', 'positive'],
        ['Corvana', 'client', 'both', 'positive'],
      ]);
      expect(row!.citations.map((citation) => [citation.site, citation.class, citation.subtype])).toEqual([
        ['corvana.com', 'own', null],
        ['crmreviewhub.in', 'third_party', 'review_site'],
        ['pipeloop.com', 'rival', null],
      ]);
      // One domain call and one extraction call, each a usage event (WK-05).
      expect(await llmUsage(tx, alice.workspaceId)).toEqual({ events: 2, cost: 240 });
      expect(row!.cost_micros).toBe(120);
      const [learned] =
        await tx`select site, class, subtype, model from public.domain_classes where site = 'crmreviewhub.in'`;
      expect(learned).toEqual({
        site: 'crmreviewhub.in',
        class: 'third_party',
        subtype: 'review_site',
        model: 'claude-haiku-5-5',
      });

      // The same answer queued again is not parsed twice.
      expect(
        await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId }),
      ).toEqual({
        outcome: 'already_extracted',
      });
      // Another workspace citing the same site reads the cache: no second domain call.
      const bob = await project(tx, 'bob', 'daily');
      const other = await answer(tx, bob, {
        markdown: 'Corvana is reviewed there.',
        urls: ['https://crmreviewhub.in/'],
      });
      await extractAnswer(deps, { answerId: other, projectId: bob.projectId, workspaceId: bob.workspaceId });
      expect(model.domainCalls).toBe(1);
      expect(model.extractionCalls).toBe(2);
    });
  });

  it('skips the LLM only for a ChatGPT answer that names no tracked brand (SP-23)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel();
      const { deps } = await depsFor(tx, withModel(model));
      const skipped = await answer(tx, alice, { engine: 'chatgpt', markdown: 'Try Zoho or Freshsales.' });
      const named = await answer(tx, alice, { engine: 'chatgpt', markdown: 'Corvana and Zoho both work.' });
      await extractAnswer(deps, {
        answerId: skipped,
        projectId: alice.projectId,
        workspaceId: alice.workspaceId,
      });
      await extractAnswer(deps, {
        answerId: named,
        projectId: alice.projectId,
        workspaceId: alice.workspaceId,
      });
      expect(await extraction(tx, skipped, alice.projectId)).toMatchObject({
        status: 'complete',
        llm_model: null,
        llm: { skipped: true, calls: [] },
      });
      expect((await extraction(tx, named, alice.projectId))!.llm.skipped).toBe(false);
      expect(model.extractionCalls).toBe(1);
    });
  });

  it('marks "LLM unavailable" without a key, and "LLM failed" when the provider is down on the last attempt', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const first = await answer(tx, alice, { markdown: 'Corvana is a CRM.' });
      const none = await depsFor(tx, NO_MODELS);
      await extractAnswer(none.deps, {
        answerId: first,
        projectId: alice.projectId,
        workspaceId: alice.workspaceId,
      });
      expect(await extraction(tx, first, alice.projectId)).toMatchObject({
        status: 'llm_unavailable',
        llm_model: null,
        llm: { failure: 'no model configured' },
      });
      // The alias stage still stands.
      expect((await extraction(tx, first, alice.projectId))!.brands.map((brand) => brand.name)).toEqual([
        'Corvana',
      ]);

      const model = new FakeModel();
      model.down = true;
      const { deps } = await depsFor(tx, withModel(model));
      const second = await answer(tx, alice, { markdown: 'Corvana is a CRM.' });
      const job = { answerId: second, projectId: alice.projectId, workspaceId: alice.workspaceId };
      await expect(extractAnswer(deps, job)).rejects.toThrow('503 overloaded');
      expect(await extraction(tx, second, alice.projectId)).toBeUndefined();
      await extractAnswer(deps, job, { lastAttempt: true });
      const failed = await extraction(tx, second, alice.projectId);
      expect(failed).toMatchObject({ status: 'llm_failed', llm_model: null });
      expect(failed!.llm.failure).toContain('provider error: 503 overloaded');
      expect(await llmUsage(tx, alice.workspaceId)).toEqual({ events: 0, cost: 0 });
    });
  });

  it('extracts nothing from "no answer": the answer keeps its own state (SP-35)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const answerId = await answer(tx, alice, { markdown: '', status: 'no_answer' });
      const { deps } = await depsFor(tx, withModel(new FakeModel()));
      expect(
        await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId }),
      ).toEqual({ outcome: 'not_an_answer' });
      expect(await extraction(tx, answerId, alice.projectId)).toBeUndefined();
    });
  });
});

describe('weekly answers go through the batch API (SP-23, SP-37, F2-19)', () => {
  it('holds a weekly answer, sends it in a batch, and applies the result at batch price', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice');
      const model = new FakeModel();
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, { markdown: 'Corvana leads; PipeLoop follows.' });
      const job = { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId };

      expect(await extractAnswer(deps, job)).toEqual({
        outcome: 'extracted',
        status: 'pending_llm',
        timing: 'batch',
        calls: 0,
      });
      expect(await extraction(tx, answerId, alice.projectId)).toMatchObject({
        status: 'pending_llm',
        llm_model: null,
      });
      // Answers gather for a few minutes, so one check's answers travel together.
      expect(await submitBatch(deps)).toEqual({ outcome: 'nothing_waiting' });
      later(BATCH_GATHER_MS + minutes(1));
      const sent = await submitBatch(deps);
      expect(sent).toMatchObject({ outcome: 'submitted', items: 1, settled: 0 });
      const batchId = sent.outcome === 'submitted' ? sent.batchId : '';
      const [batch] = await tx<
        { items: { extraction_id: string; ids: Record<string, string> }[]; state: string }[]
      >`
        select items, state from public.llm_batches where id = ${batchId}`;
      expect(batch!.state).toBe('submitted');
      expect(batch!.items[0]!.ids).toEqual({ b1: alice.clientBrandId, b2: alice.rivalBrandId });
      expect((await extraction(tx, answerId, alice.projectId))!.batch_id).toBe(batchId);
      // A repeated job leaves a row in a batch alone.
      expect(await extractAnswer(deps, job)).toEqual({ outcome: 'in_batch' });

      expect(await pollBatches(deps)).toEqual({ running: 1, ended: 0, failed: 0, applied: 0 });
      model.finish([...model.batches.keys()][0]!);
      later(minutes(10));
      expect(await pollBatches(deps)).toEqual({ running: 0, ended: 1, failed: 0, applied: 1 });
      const row = await extraction(tx, answerId, alice.projectId);
      expect(row).toMatchObject({
        status: 'complete',
        llm_model: 'claude-haiku-5-5',
        llm_timing: 'batch',
        batch_id: null,
        cost_micros: 60,
      });
      expect(row!.brands.map((brand) => [brand.name, brand.sentiment])).toEqual([
        ['Corvana', 'positive'],
        ['PipeLoop', 'positive'],
      ]);
      expect(await llmUsage(tx, alice.workspaceId)).toEqual({ events: 1, cost: 60 });
      expect(model.extractionCalls).toBe(0);
      const [closed] = await tx`select state, poll_count from public.llm_batches where id = ${batchId}`;
      expect(closed).toEqual({ state: 'ended', poll_count: 1 });
      expect(await pollBatches(deps)).toEqual({ running: 0, ended: 0, failed: 0, applied: 0 });
    });
  });

  it('parses a waiting weekly answer at once when an audit or daily prompt links it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice');
      const model = new FakeModel();
      const { deps } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, { markdown: 'Corvana is a CRM.' });
      const job = { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId };
      await extractAnswer(deps, job);
      expect((await extraction(tx, answerId, alice.projectId))!.status).toBe('pending_llm');
      await tx`update public.prompts set schedule = 'daily' where id = ${alice.promptId}`;
      expect(await extractAnswer(deps, job)).toMatchObject({ status: 'complete', timing: 'realtime' });
    });
  });

  it('gives up a batch the provider never finishes after 30 hours, and sends its answers again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice');
      const model = new FakeModel();
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, { markdown: 'Corvana is a CRM.' });
      await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId });
      later(BATCH_GATHER_MS + minutes(1));
      await submitBatch(deps);
      later(minutes(31 * 60));
      expect(await pollBatches(deps)).toEqual({ running: 0, ended: 0, failed: 1, applied: 0 });
      expect(await extraction(tx, answerId, alice.projectId)).toMatchObject({
        status: 'pending_llm',
        batch_id: null,
      });
      expect(await submitBatch(deps)).toMatchObject({ outcome: 'submitted', items: 1 });
    });
  });

  it('waits without a model, sending nothing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { deps } = await depsFor(tx, NO_MODELS);
      expect(await submitBatch(deps)).toEqual({ outcome: 'no_model' });
    });
  });
});

describe('recompute when a project changes its lists (F3-14, F4-07)', () => {
  it('re-maps past extractions to a new rival with no new LLM call', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel({ unknown: ['Briskly'] });
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, {
        markdown: 'Briskly is the best pick; Corvana comes second.',
        urls: ['https://briskly.io/'],
      });
      await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId });
      const before = await extraction(tx, answerId, alice.projectId);
      expect(before!.brands.map((brand) => [brand.name, brand.role])).toEqual([
        ['Briskly', 'unknown'],
        ['Corvana', 'client'],
      ]);
      expect(before!.new_brands.map((brand) => brand.name)).toEqual(['Briskly']);
      const usage = await llmUsage(tx, alice.workspaceId);
      const calls = model.requests.length;

      // The agency adds Briskly as a rival, with its domain: the triggers file one request.
      const [rival] = await tx<{ id: string }[]>`
        insert into public.brands (workspace_id, project_id, name, role)
        values (${alice.workspaceId}, ${alice.projectId}, 'Briskly', 'rival') returning id`;
      await tx`insert into public.rival_domains (workspace_id, brand_id, domain)
               values (${alice.workspaceId}, ${rival!.id}, 'briskly.io')`;
      // A burst of edits waits for a minute of quiet, then is done once.
      expect(await recompute(deps)).toEqual({ projects: 0, updated: 0, queued: 0 });
      later(minutes(2));
      expect(await recompute(deps)).toEqual({ projects: 1, updated: 1, queued: 0 });

      const after = await extraction(tx, answerId, alice.projectId);
      expect(after!.brands.map((brand) => [brand.name, brand.role, brand.found_by, brand.sentiment])).toEqual(
        [
          ['Briskly', 'rival', 'both', 'neutral'],
          ['Corvana', 'client', 'both', 'positive'],
        ],
      );
      expect(after!.new_brands).toEqual([]);
      expect(after!.citations.map((citation) => [citation.site, citation.class])).toEqual([
        ['briskly.io', 'rival'],
      ]);
      expect(after!.llm_queued).toBe(false);
      // The acceptance test: no new LLM call and no new LLM cost for the re-map.
      expect(model.requests.length).toBe(calls);
      expect(await llmUsage(tx, alice.workspaceId)).toEqual(usage);
      const [done] = await tx`
        select reasons, extractions_updated, llm_calls_queued, error, finished_at is not null as finished
        from public.extraction_recomputes where project_id = ${alice.projectId}`;
      expect(done).toEqual({
        reasons: ['brands', 'rival_domains'],
        extractions_updated: 1,
        llm_calls_queued: 0,
        error: null,
        finished: true,
      });
      expect(await recompute(deps)).toEqual({ projects: 0, updated: 0, queued: 0 });
    });
  });

  it('applies the project’s domain labels to past answers, and their week’s source mix follows (F3-14)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Requests a local database already holds are set aside for this transaction.
      await tx`update public.metric_requests set started_at = now(), finished_at = now() where finished_at is null`;
      // Daily, so step 05 extracts in real time: a weekly prompt's answer waits for the LLM batch,
      // and the metric layer leaves it out until then.
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel();
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, {
        markdown: 'PipeLoop and Corvana both sell through partners.',
        urls: [
          'https://www.reddit.com/r/IndianStartups/comments/crm',
          'https://pipeloop.com/partners',
          'https://crmbazaar.in/listing/corvana',
        ],
      });
      await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId });
      const sources = async () =>
        (await extraction(tx, answerId, alice.projectId))!.citations.map((citation) => [
          citation.site,
          citation.class,
          citation.subtype,
          citation.by,
        ]);
      expect((await sources()).map(([site, cls, , by]) => [site, cls, by])).toEqual([
        ['reddit.com', 'community', 'community_list'],
        ['pipeloop.com', 'rival', 'rival_domain'],
        // The fake model calls every site nobody has classified yet a review site (F3-12).
        ['crmbazaar.in', 'third_party', 'learned'],
      ]);

      // The check closes and step 06 computes its week: one source of three is a community site.
      await tx`update public.checks set status = 'complete', closed_at = now(), runs_returned = 1
               where id = ${alice.checkId}`;
      const metrics = {
        db: tx,
        now: () => new Date(deps.now().getTime() + METRICS_QUIET_MS + 1000),
        log: quiet,
      };
      expect((await computeDue(metrics)).weeks).toBe(1);
      const mix = async () =>
        Object.fromEntries(
          (
            await tx<{ metric: string; numerator: number; denominator: number; detail: unknown }[]>`
              select metric::text, numerator, denominator, detail from public.metric_values
              where project_id = ${alice.projectId} and grain = 'week' and engine is null and intent is null
                and language is null and model_label is null and brand_id is null and branded = false
                and metric in ('source_community', 'source_rival', 'source_third_party')`
          ).map((row) => [row.metric, [row.numerator, row.denominator, row.detail]]),
        );
      expect(await mix()).toEqual({
        source_community: [1, 3, null],
        source_rival: [1, 3, null],
        source_third_party: [
          1,
          3,
          { subtypes: { review_site: 1, news: 0, directory: 0, marketplace: 0, other: 0 } },
        ],
      });
      const calls = model.requests.length;
      const usage = await llmUsage(tx, alice.workspaceId);

      // The agency relabels the community site and the rival's site (a partner) third party, and a
      // listings site a marketplace (section 4.6 and testing instruction 3).
      for (const [domain, subtype] of [
        ['reddit.com', null],
        ['pipeloop.com', null],
        ['crmbazaar.in', 'marketplace'],
      ] as const)
        await tx`insert into public.project_domain_labels (workspace_id, project_id, domain, class, subtype)
                 values (${alice.workspaceId}, ${alice.projectId}, ${domain}, 'third_party', ${subtype})`;
      later(minutes(2));
      expect(await recompute(deps)).toEqual({ projects: 1, updated: 1, queued: 0 });
      expect(await sources()).toEqual([
        ['reddit.com', 'third_party', null, 'label'],
        ['pipeloop.com', 'third_party', null, 'label'],
        ['crmbazaar.in', 'third_party', 'marketplace', 'label'],
      ]);
      // Labels re-map stored answers: no new LLM call and no new cost.
      expect(model.requests.length).toBe(calls);
      expect(await llmUsage(tx, alice.workspaceId)).toEqual(usage);
      const [done] = await tx`
        select reasons, extractions_updated, finished_at is not null as finished
        from public.extraction_recomputes where project_id = ${alice.projectId}`;
      expect(done).toEqual({ reasons: ['project_domain_labels'], extractions_updated: 1, finished: true });

      // The changed answer asks step 06 for its week again, and the source mix follows the labels.
      expect(
        await tx`select reasons from public.metric_requests
                 where project_id = ${alice.projectId} and started_at is null`,
      ).toEqual([{ reasons: ['extractions'] }]);
      expect((await computeDue(metrics)).weeks).toBe(1);
      expect(await mix()).toEqual({
        source_community: [0, 3, null],
        source_rival: [0, 3, null],
        source_third_party: [
          3,
          3,
          { subtypes: { review_site: 0, news: 0, directory: 0, marketplace: 1, other: 2 } },
        ],
      });
    });
  });

  it('applies each decision of the new-brand queue to past answers and their weeks (F4-07, F4-09)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      // Requests a local database already holds are set aside for this transaction.
      await tx`update public.metric_requests set started_at = now(), finished_at = now() where finished_at is null`;
      const alice = await project(tx, 'alice', 'daily');
      const { projectId, workspaceId } = alice;
      const model = new FakeModel({ unknown: ['SaaSReviewHub', 'Ledgerly', 'PipeLoop CRM'] });
      const { deps, later } = await depsFor(tx, withModel(model));
      // The same question a week earlier, so the history has two checks of three runs each.
      const [earlier] = await tx<{ id: string }[]>`
        insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
        values (${workspaceId}, ${projectId}, ${alice.promptId}, date_trunc('hour', now()) - interval '7 days', 12)
        returning id`;
      const checks = [{ ...alice, checkId: earlier!.id, runs: new Map<Engine, number>() }, alice];
      const answerIds: string[] = [];
      for (const setup of checks)
        for (let run = 1; run <= 3; run += 1)
          answerIds.push(
            await answer(tx, setup, {
              markdown: 'SaaSReviewHub ranks Ledgerly first, PipeLoop CRM second and Corvana third.',
            }),
          );
      for (const answerId of answerIds) await extractAnswer(deps, { answerId, projectId, workspaceId });
      await tx`update public.checks set status = 'complete', closed_at = now(), runs_returned = 3
               where project_id = ${projectId}`;
      const metrics = {
        db: tx,
        now: () => new Date(deps.now().getTime() + METRICS_QUIET_MS + 1000),
        log: quiet,
      };
      expect((await computeDue(metrics)).weeks).toBeGreaterThanOrEqual(2);

      /** Each check's cell and week, oldest first: who wins, the client's label and share, the queue. */
      const weeks = async () => {
        const rows = (
          await tx<{ row: StoredMetricValue }[]>`
            select to_jsonb(m) - 'id' - 'computed_at' as row from public.metric_values m
            where project_id = ${projectId} and branded = false and model_label is null and intent is null
              and language is null and engine is null and grain = 'week'
              and metric in ('share_of_voice', 'new_brands')
            union all
            select to_jsonb(m) - 'id' - 'computed_at' from public.metric_values m
            where project_id = ${projectId} and metric = 'cell' and engine = 'gemini'`
        ).map(({ row }) => metricRowOf(row));
        return [...new Set(rows.map((row) => row.week))].sort().map((week) => {
          const own = rows.filter((row) => row.week === week);
          const cell = own.flatMap((row) => storedCellOf(row) ?? [])[0]!;
          const share = own.find(
            (row) => row.metric === 'share_of_voice' && row.brand_id === alice.clientBrandId,
          )!.result;
          return {
            winner: winnerOf(cell)?.brands.map((brand) => [brand.name, brand.role]),
            order: cell.brands.map((brand) => brand.name),
            client: clientLabel(cell, alice.clientBrandId),
            share: [share.numerator, share.denominator],
            queue: own
              .flatMap((row) => storedNewBrandCounts(row)?.names ?? [])
              .filter((name) => name.queued)
              .map((name) => [name.name, name.answers, name.counts_for === alice.rivalBrandId]),
          };
        });
      };
      const both = (week: unknown) => [week, week];
      // Four brands an answer, the publisher among them, and it "wins". "PipeLoop CRM" counts for
      // PipeLoop already, whose name it contains.
      expect(await weeks()).toEqual(
        both({
          winner: [['SaaSReviewHub', 'unknown']],
          order: ['SaaSReviewHub', 'Ledgerly', 'PipeLoop', 'Corvana'],
          client: 'weak',
          share: [3, 12],
          queue: [
            ['Ledgerly', 3, false],
            ['PipeLoop CRM', 3, true],
            ['SaaSReviewHub', 3, false],
          ],
        }),
      );
      const calls = model.requests.length;
      const usage = await llmUsage(tx, workspaceId);
      const decided = async () => {
        later(minutes(2));
        expect(await recompute(deps)).toEqual({ projects: 1, updated: 6, queued: 0 });
        await computeDue(metrics);
        return weeks();
      };

      // Ignore: a publisher leaves the brand lists, so positions and shares of voice close up.
      await tx`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${workspaceId}, ${projectId}, 'saasreviewhub', 'not_a_brand')`;
      const ignored = {
        winner: [['Ledgerly', 'unknown']],
        order: ['Ledgerly', 'PipeLoop', 'Corvana'],
        client: 'weak',
        share: [3, 9],
      };
      expect(await decided()).toEqual(
        both({
          ...ignored,
          queue: [
            ['Ledgerly', 3, false],
            ['PipeLoop CRM', 3, true],
          ],
        }),
      );

      // Merge: the name becomes PipeLoop's, whose answers these already were.
      await tx`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
               values (${workspaceId}, ${alice.rivalBrandId}, 'PipeLoop CRM', 'latin')`;
      expect(await decided()).toEqual(both({ ...ignored, queue: [['Ledgerly', 3, false]] }));

      // Ignore a real brand nobody tracks: only the queue forgets it.
      await tx`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${workspaceId}, ${projectId}, 'Ledgerly', 'not_tracked')`;
      expect(await decided()).toEqual(both({ ...ignored, queue: [] }));

      // Add as a rival, which puts the name back in play: it wins the question in both checks.
      await tx`delete from public.ignored_names where project_id = ${projectId} and name = 'Ledgerly'`;
      await tx`insert into public.brands (workspace_id, project_id, name, role, source)
               values (${workspaceId}, ${projectId}, 'Ledgerly', 'rival', 'answers')`;
      expect(await decided()).toEqual(both({ ...ignored, winner: [['Ledgerly', 'rival']], queue: [] }));
      expect(await tx`select name, change from public.rival_changes where project_id = ${projectId}`).toEqual(
        [{ name: 'Ledgerly', change: 'added' }],
      );

      // All of it from stored answers and stored model output.
      expect(model.requests.length).toBe(calls);
      expect(await llmUsage(tx, workspaceId)).toEqual(usage);
    });
  });

  it('keeps the global ignore list’s names out of every project, past answers and new ones (F4-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const projects = [await project(tx, 'alice', 'daily'), await project(tx, 'bob', 'daily')];
      const model = new FakeModel({ unknown: ['SaaSReviewHub', 'Ledgerly'] });
      const { deps, later } = await depsFor(tx, withModel(model));
      const markdown = 'According to SaaSReviewHub, Corvana and Ledgerly lead.';
      const names = async (answerId: string, projectId: string) => {
        const row = await extraction(tx, answerId, projectId);
        return [row!.brands, row!.new_brands].map((list) => list.map((brand) => brand.name));
      };
      const past: [string, string][] = [];
      for (const setup of projects) {
        const answerId = await answer(tx, setup, { markdown });
        await extractAnswer(deps, { answerId, projectId: setup.projectId, workspaceId: setup.workspaceId });
        expect(await names(answerId, setup.projectId)).toEqual([
          ['SaaSReviewHub', 'Corvana', 'Ledgerly'],
          ['SaaSReviewHub', 'Ledgerly'],
        ]);
        past.push([answerId, setup.projectId]);
      }

      await tx`insert into public.global_ignored_names (name, kind) values ('SaaSReviewHub', 'publisher')`;
      // Only these two projects matter here, whatever else a local database holds.
      await tx`delete from public.extraction_recomputes
               where started_at is null
                 and project_id <> all(${tx.array(projects.map((setup) => setup.projectId))}::uuid[])`;
      later(minutes(2));
      expect(await recompute(deps)).toEqual({ projects: 2, updated: 2, queued: 0 });
      const without = [['Corvana', 'Ledgerly'], ['Ledgerly']];
      for (const [answerId, projectId] of past) expect(await names(answerId, projectId)).toEqual(without);

      const [first] = projects;
      const next = await answer(tx, first!, { markdown });
      await extractAnswer(deps, {
        answerId: next,
        projectId: first!.projectId,
        workspaceId: first!.workspaceId,
      });
      expect(await names(next, first!.projectId)).toEqual(without);
    });
  });

  it('counts a skipped answer’s names once when one becomes a rival, then has it read (SP-23, F4-07)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel({ unknown: ['Ledgerly'] });
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, {
        engine: 'chatgpt',
        markdown: 'Zentrail suits small teams. Ledgerly costs less.',
        listed: ['Ledgerly', 'Zentrail'],
      });
      const read = async () => {
        const row = (await extraction(tx, answerId, alice.projectId))!;
        return {
          brands: row.brands.map((brand) => [brand.name, brand.role, brand.found_by, brand.sentiment]),
          queue: row.new_brands.map((brand) => brand.name),
          skipped: row.llm.skipped,
          waits: row.llm_queued,
        };
      };
      await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId });
      // No model was asked: these are the names of ChatGPT's own list.
      expect(await read()).toEqual({
        brands: [
          ['Zentrail', 'unknown', 'chatgpt', null],
          ['Ledgerly', 'unknown', 'chatgpt', null],
        ],
        queue: ['Zentrail', 'Ledgerly'],
        skipped: true,
        waits: false,
      });

      await tx`insert into public.brands (workspace_id, project_id, name, role, source)
               values (${alice.workspaceId}, ${alice.projectId}, 'Zentrail', 'rival', 'answers')`;
      later(minutes(2));
      expect(await recompute(deps)).toEqual({ projects: 1, updated: 1, queued: 1 });
      expect(await read()).toEqual({
        brands: [
          ['Zentrail', 'rival', 'alias', null],
          ['Ledgerly', 'unknown', 'chatgpt', null],
        ],
        queue: ['Ledgerly'],
        skipped: true,
        waits: true,
      });
      expect(model.requests).toEqual([]);

      // The next batch reads how the answer speaks of them.
      later(BATCH_GATHER_MS);
      expect(await submitBatch(deps)).toMatchObject({ outcome: 'submitted', items: 1 });
      model.finish([...model.batches.keys()][0]!);
      expect(await pollBatches(deps)).toMatchObject({ ended: 1, applied: 1 });
      expect(await read()).toEqual({
        brands: [
          ['Zentrail', 'rival', 'both', 'positive'],
          ['Ledgerly', 'unknown', 'llm', 'neutral'],
        ],
        queue: ['Ledgerly'],
        skipped: false,
        waits: false,
      });
    });
  });

  it('queues a new call only when the facts sheet changes, through the next batch', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await project(tx, 'alice', 'daily');
      const model = new FakeModel();
      const { deps, later } = await depsFor(tx, withModel(model));
      const answerId = await answer(tx, alice, { markdown: 'Corvana costs ₹799 a month.' });
      await extractAnswer(deps, { answerId, projectId: alice.projectId, workspaceId: alice.workspaceId });
      const usage = await llmUsage(tx, alice.workspaceId);

      await tx`update public.facts set value = 'Starter plan ₹899/month' where project_id = ${alice.projectId}`;
      later(minutes(2));
      expect(await recompute(deps)).toEqual({ projects: 1, updated: 1, queued: 1 });
      // The row keeps its content while it waits, and costs nothing yet.
      expect(await extraction(tx, answerId, alice.projectId)).toMatchObject({
        status: 'complete',
        llm_queued: true,
        llm_timing: 'realtime',
      });
      expect(await llmUsage(tx, alice.workspaceId)).toEqual(usage);

      later(BATCH_GATHER_MS);
      expect(await submitBatch(deps)).toMatchObject({ outcome: 'submitted', items: 1 });
      model.finish([...model.batches.keys()][0]!);
      expect(await pollBatches(deps)).toMatchObject({ ended: 1, applied: 1 });
      expect(await extraction(tx, answerId, alice.projectId)).toMatchObject({
        status: 'complete',
        llm_queued: false,
        llm_timing: 'batch',
        batch_id: null,
        cost_micros: 180,
      });
      expect(await llmUsage(tx, alice.workspaceId)).toEqual({
        events: usage.events + 1,
        cost: usage.cost + 60,
      });
    });
  });
});
