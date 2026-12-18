import type { ExtractionStatus, LlmTiming } from '@cq/core';
import {
  answerForExtraction,
  answersForExtraction,
  auditReadsAnswers,
  claimRecompute,
  closeBatch,
  batchPolled,
  extractionFor,
  extractionTiming,
  extractionsByIds,
  finishRecompute,
  openBatches,
  projectExtractions,
  recordBatch,
  saveExtraction,
  updateExtraction,
  waitingForBatch,
  type BatchItemRecord,
  type ExtractionScope,
  type OpenBatch,
  type StoredExtraction,
} from '@cq/db/pipeline';
import {
  extractionRecord,
  readLlmRecord,
  readModelOutput,
  type BatchItem,
  type BatchPoll,
  type Extraction,
  type LlmOutcome,
  LLM_ATTEMPTS,
} from '@cq/extraction';
import type { ExtractJobData } from '../pipeline/context';
export { NO_MODELS, type ExtractDeps } from './project';
import {
  answerInput,
  learnSites,
  loadProject,
  metered,
  runKey,
  type ExtractDeps,
  type LoadedProject,
} from './project';

/*
 * The extract worker (step 05 sections 4.4 and 4.5). Each answer is extracted once per linked
 * project: the alias stage and classification always, the LLM pass in real time for audits and
 * daily prompts and through a weekly batch otherwise (F2-19, SP-23, SP-37). Recomputes re-map
 * stored output when a project's lists change, with no new LLM call unless the facts sheet changed
 * (F3-14, F4-07).
 */

/** Answers gather this long before a batch takes them, so one check's answers go together. */
export const BATCH_GATHER_MS = 5 * 60_000;
/** The most requests one batch carries (both providers accept far more; this keeps jobs short). */
export const BATCH_MAX_ITEMS = 2_000;
/** A batch the provider has not finished after this long is given up and its answers sent again. */
export const BATCH_GIVE_UP_MS = 30 * 60 * 60_000;
/** A recompute waits for a minute of quiet, so a burst of edits is done once. */
export const RECOMPUTE_QUIET_MS = 60_000;
/** A recompute started this long ago and never finished is taken again. */
export const RECOMPUTE_STALE_MS = 30 * 60_000;
/** Recompute requests one job takes at most; the next run takes the rest. */
const RECOMPUTES_PER_RUN = 20;
const PAGE = 200;

export type ExtractOutcome =
  | {
      readonly outcome: 'extracted';
      readonly status: ExtractionStatus;
      readonly timing: LlmTiming;
      readonly calls: number;
    }
  | { readonly outcome: 'in_batch' | 'no_project' | 'already_extracted' | 'not_an_answer' | 'audit_over' };

/** Statuses an answer keeps when it is queued again: only a list change re-maps them (recompute). */
const SETTLED: readonly ExtractionStatus[] = ['complete', 'llm_failed'];

/**
 * One answer for one linked project (an `extract-answer` job). A provider outage fails the job so
 * BullMQ tries again; on the last attempt (`lastAttempt`) the alias-only result is kept, marked
 * "LLM failed" (step 05 section 4.2), so the answer is never left without an extraction.
 */
export async function extractAnswer(
  deps: ExtractDeps,
  data: ExtractJobData,
  options: { readonly lastAttempt?: boolean } = {},
): Promise<ExtractOutcome> {
  const { db } = deps;
  const answer = await answerForExtraction(db, data.answerId);
  // The collector stored the answer before queuing this job; a missing one is a real fault.
  if (!answer) throw new Error(`answer ${data.answerId} not found`);
  // "No answer", "no AI Overview" and errors are states of the answer itself, shown as such and never
  // read as an answer that names no brand (SP-35): there is nothing to extract.
  if (answer.status !== 'ok') return { outcome: 'not_an_answer' };
  const loaded = await loadProject(db, data.projectId);
  if (!loaded) return { outcome: 'no_project' };
  // An answer that came in after its audit was scored is read by nobody, so no model call is spent on it.
  if (loaded.project.audit && !(await auditReadsAnswers(db, data.projectId)))
    return { outcome: 'audit_over' };
  const timing = await extractionTiming(db, data.answerId, data.projectId);
  const existing = await extractionFor(db, data.answerId, data.projectId);
  if (existing?.batchId) return { outcome: 'in_batch' };
  // The same answer linked again (another run of the project) is not parsed twice; one waiting for
  // its weekly batch is parsed now if an audit or a daily prompt has since linked it.
  if (existing && SETTLED.includes(existing.status as ExtractionStatus))
    return { outcome: 'already_extracted' };
  if (existing?.status === 'pending_llm' && timing === 'batch') return { outcome: 'already_extracted' };

  const scope: ExtractionScope = {
    workspaceId: loaded.project.workspaceId,
    projectId: data.projectId,
    answerId: data.answerId,
  };
  const input = answerInput(answer);
  let domainCalls = 0;
  try {
    domainCalls = await learnSites(deps, loaded, input, scope, true);
  } catch (error) {
    // Unknown sites stay third party until a later answer cites them; extraction goes on.
    deps.log.warn(`extract: domain classification failed (${messageOf(error)})`);
  }
  const { extractor } = loaded;
  const model = deps.models.current;
  const prepared = extractor.prepare(input);

  let extraction: Extraction;
  if (prepared.skip) extraction = extractor.finish(input, prepared, []);
  else if (model === null) extraction = await extractor.extractNow(input, null);
  else if (timing === 'batch') extraction = extractor.pending(input);
  else {
    try {
      extraction = await extractor.extractNow(input, model);
    } catch (error) {
      if (!options.lastAttempt) throw error;
      extraction = extractor.finish(input, prepared, [], { failure: `provider error: ${messageOf(error)}` });
    }
  }

  await saveExtraction(
    db,
    scope,
    extractionRecord(extraction),
    metered(extraction.llm.calls, runKey(scope)),
    deps.now(),
  );
  return {
    outcome: 'extracted',
    status: extraction.status,
    timing,
    calls: extraction.llm.calls.length + domainCalls,
  };
}

// Weekly batches ------------------------------------------------------------------------------------

export type SubmitOutcome =
  | {
      readonly outcome: 'submitted';
      readonly batchId: string;
      readonly items: number;
      readonly settled: number;
    }
  | { readonly outcome: 'no_model' | 'nothing_waiting' }
  | { readonly outcome: 'settled'; readonly settled: number };

/**
 * Sends the extractions waiting for the LLM in one batch (an `extract-batch-submit` job): weekly
 * answers, and rows a recompute queued. Each request is built from the project as it is now; an
 * answer that no longer needs the LLM (its brands changed) is settled without a call.
 */
export async function submitBatch(deps: ExtractDeps): Promise<SubmitOutcome> {
  const model = deps.models.current;
  if (model === null) return { outcome: 'no_model' };
  const { db } = deps;
  const now = deps.now();
  const rows = await waitingForBatch(db, {
    before: new Date(now.getTime() - BATCH_GATHER_MS),
    limit: BATCH_MAX_ITEMS,
  });
  if (rows.length === 0) return { outcome: 'nothing_waiting' };

  const answers = await answersForExtraction(
    db,
    rows.map((row) => row.answerId),
  );
  const projects = await loadProjects(deps, rows);
  const items: BatchItem[] = [];
  const records: BatchItemRecord[] = [];
  let settled = 0;
  for (const row of rows) {
    const loaded = projects.get(row.projectId);
    const answer = answers.get(row.answerId);
    if (!loaded || !answer) continue;
    const input = answerInput(answer);
    await learnSites(deps, loaded, input, row, false);
    const prepared = loaded.extractor.prepare(input);
    if (prepared.skip || prepared.request === null) {
      const extraction = row.llmQueued
        ? loaded.extractor.remap(input, readLlmRecord(row.llm), row.status as ExtractionStatus)
        : loaded.extractor.finish(input, prepared, []);
      await updateExtraction(db, row, extractionRecord(extraction), { now });
      settled += 1;
      continue;
    }
    const context = loaded.extractor.requestContext;
    items.push({ id: row.id, request: prepared.request });
    records.push({ extraction_id: row.id, ids: context.ids, facts_hash: context.factsHash });
  }
  if (items.length === 0) return { outcome: 'settled', settled };

  const providerBatchId = await model.submitBatch(items);
  const batchId = await recordBatch(
    db,
    { provider: model.provider, model: model.model, providerBatchId, items: records },
    deps.now(),
  );
  deps.log.info(`extract: batch ${batchId} sent with ${items.length} answers`);
  return { outcome: 'submitted', batchId, items: items.length, settled };
}

export interface PollOutcome {
  readonly running: number;
  readonly ended: number;
  readonly failed: number;
  readonly applied: number;
}

/**
 * Reads every open batch (an `extract-batch-poll` job) and applies the results of those that
 * ended. A batch the provider lost or never finished is given up after 30 hours, and its answers
 * wait for the next one.
 */
export async function pollBatches(deps: ExtractDeps): Promise<PollOutcome> {
  const { db } = deps;
  const result = { running: 0, ended: 0, failed: 0, applied: 0 };
  for (const batch of await openBatches(db)) {
    const model = deps.models.byProvider[batch.provider];
    const age = deps.now().getTime() - new Date(batch.submittedAt).getTime();
    if (!model) {
      deps.log.warn(`extract: batch ${batch.id} waits for a ${batch.provider} key to be read`);
      result.running += 1;
      continue;
    }
    let poll: BatchPoll;
    try {
      poll = await model.pollBatch(
        batch.providerBatchId,
        batch.items.map((item) => item.extraction_id),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'batch could not be read';
      if (age > BATCH_GIVE_UP_MS) {
        await closeBatch(db, batch.id, 'failed', message, deps.now());
        result.failed += 1;
      } else {
        await batchPolled(db, batch.id, message, deps.now());
        result.running += 1;
      }
      continue;
    }
    if (poll.status === 'running') {
      if (age > BATCH_GIVE_UP_MS) {
        await closeBatch(db, batch.id, 'failed', 'no result after 30 hours', deps.now());
        result.failed += 1;
      } else {
        await batchPolled(db, batch.id, null, deps.now());
        result.running += 1;
      }
      continue;
    }
    result.applied += await applyBatch(deps, batch, poll.results);
    await closeBatch(db, batch.id, 'ended', null, deps.now());
    result.ended += 1;
  }
  return result;
}

async function applyBatch(
  deps: ExtractDeps,
  batch: OpenBatch,
  results: Extract<BatchPoll, { status: 'ended' }>['results'],
): Promise<number> {
  const { db } = deps;
  const rows = new Map(
    (
      await extractionsByIds(
        db,
        batch.items.map((item) => item.extraction_id),
      )
    ).map((row) => [row.id, row]),
  );
  const answers = await answersForExtraction(
    db,
    [...rows.values()].map((row) => row.answerId),
  );
  const projects = await loadProjects(deps, [...rows.values()]);
  const current = deps.models.current;
  let applied = 0;
  for (const item of batch.items) {
    const row = rows.get(item.extraction_id);
    if (!row || row.batchId !== batch.id) continue;
    const loaded = projects.get(row.projectId);
    const answer = answers.get(row.answerId);
    if (!loaded || !answer) continue;
    const { extractor } = loaded;
    const input = answerInput(answer);
    await learnSites(deps, loaded, input, row, false);
    const prepared = extractor.prepare(input);
    const result = results.get(item.extraction_id);
    const context = { ids: item.ids, factsHash: item.facts_hash };
    const outcomes: LlmOutcome[] = [];
    let extraction: Extraction;

    if (result?.status === 'ok' && readModelOutput(result.json) !== null) {
      outcomes.push(result);
      extraction = extractor.finish(input, prepared, outcomes, { context });
    } else {
      // An invalid result gets its one retry in real time; an item the provider could not answer
      // gets the call and the retry in real time (SP-19).
      if (result && result.status !== 'failed') outcomes.push(result);
      let failure: string | undefined;
      if (result?.status === 'failed') failure = `batch item ${result.reason}`;
      if (prepared.request !== null && current !== null) {
        try {
          for (let attempt = outcomes.length; attempt < LLM_ATTEMPTS; attempt += 1) {
            const outcome = await current.extract(prepared.request);
            outcomes.push(outcome);
            if (outcome.status === 'ok' && readModelOutput(outcome.json) !== null) break;
          }
        } catch (error) {
          failure = `provider error: ${messageOf(error)}`;
        }
      }
      extraction = extractor.finish(input, prepared, outcomes, {
        unavailable: outcomes.length === 0 && current === null,
        ...(failure === undefined ? {} : { failure }),
      });
    }

    // A re-check that failed keeps the brands and claims the row had.
    if (row.llmQueued && extraction.llm.output === null) {
      extraction = {
        ...extractor.remap(input, readLlmRecord(row.llm), row.status as ExtractionStatus),
        costMicros: extraction.costMicros,
      };
    }
    // The facts sheet changed while the batch ran: the claims need one more call.
    const queue = extraction.llm.output !== null && extractor.needsNewCall(input, extraction.llm);
    const calls = metered(outcomes, `batch:${batch.id}:${item.extraction_id}`);
    const content = extractionRecord(extraction);
    if (await updateExtraction(db, row, content, { calls, queue, onlyInBatch: batch.id, now: deps.now() })) {
      applied += 1;
    }
  }
  return applied;
}

async function loadProjects(
  deps: ExtractDeps,
  rows: readonly StoredExtraction[],
): Promise<Map<string, LoadedProject>> {
  const projects = new Map<string, LoadedProject>();
  for (const projectId of new Set(rows.map((row) => row.projectId))) {
    const loaded = await loadProject(deps.db, projectId);
    if (loaded) projects.set(projectId, loaded);
  }
  return projects;
}

// Recomputes ----------------------------------------------------------------------------------------

export interface RecomputeOutcome {
  readonly projects: number;
  readonly updated: number;
  readonly queued: number;
}

/**
 * Recomputes the past extractions of projects whose brands, aliases, rivals, domains, labels or
 * facts changed (an `extract-recompute` job; F3-14, F4-07). The alias stage and classification run
 * again and the stored LLM output is re-mapped to the new brand list, with no call. An extraction
 * whose claims were judged against an older facts sheet, or a skipped answer that now names a
 * tracked brand, is queued for the next batch and keeps its re-mapped content meanwhile.
 * Extractions waiting for a batch are left to it.
 */
export async function recompute(deps: ExtractDeps): Promise<RecomputeOutcome> {
  const { db } = deps;
  const total = { projects: 0, updated: 0, queued: 0 };
  for (let run = 0; run < RECOMPUTES_PER_RUN; run += 1) {
    const now = deps.now();
    const claimed = await claimRecompute(db, {
      quietBefore: new Date(now.getTime() - RECOMPUTE_QUIET_MS),
      staleBefore: new Date(now.getTime() - RECOMPUTE_STALE_MS),
      now,
    });
    if (!claimed) break;
    let updated = 0;
    let queued = 0;
    try {
      const loaded = await loadProject(db, claimed.projectId);
      let after: string | null = null;
      for (;;) {
        if (!loaded) break;
        const page = await projectExtractions(db, claimed.projectId, { after, limit: PAGE });
        if (page.length === 0) break;
        for (const { extraction: row, answer } of page) {
          after = row.id;
          if (row.status === 'pending_llm' || row.batchId !== null) continue;
          const input = answerInput(answer);
          await learnSites(deps, loaded, input, row, false);
          const stored = readLlmRecord(row.llm);
          const needs = loaded.extractor.needsNewCall(input, stored);
          const extraction = loaded.extractor.remap(input, stored, row.status as ExtractionStatus);
          const written = await updateExtraction(db, row, extractionRecord(extraction), {
            queue: needs || row.llmQueued,
            onlyOutsideBatch: true,
            now: deps.now(),
          });
          if (!written) continue;
          updated += 1;
          if (needs && !row.llmQueued) queued += 1;
        }
      }
    } catch (error) {
      await finishRecompute(db, claimed.id, { updated, queued, error: messageOf(error) }, deps.now());
      throw error;
    }
    await finishRecompute(db, claimed.id, { updated, queued, error: null }, deps.now());
    total.projects += 1;
    total.updated += updated;
    total.queued += queued;
  }
  return total;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown error');
