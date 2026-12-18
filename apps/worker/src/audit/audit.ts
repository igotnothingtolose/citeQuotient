import { auditSteps, type AuditStep } from '@cq/audit';
import {
  AUDIT_PDF_STALE_MS,
  AUDIT_STAGE_ATTEMPTS,
  AUDIT_STAGE_STALE_MS,
  claimAuditStage,
  dueAudits,
  failAudit,
  filesToDelete,
  releaseAuditStage,
  settleDeletedFiles,
  type DueAudit,
} from '@cq/db/pipeline';
import type { PipelineContext } from '../pipeline/context';
import { askAgainLive, endCollection, submitAudit } from './collect';
import type { AuditDeps } from './deps';
import { printAudit } from './pdf';
import { prepareAudit } from './prepare';
import { readPagesAhead, scoreAudit } from './score';

/**
 * The instant audit's clock (step 10 section 4.1; F1-08, F1-19). Every few seconds one job looks at
 * the audits that are running and does what is due for each. All state is in the database, so the
 * next look, on this worker or another, carries on where a restart left off.
 */

/** What a look may do for an audit: a step of its clock, or printing the published report. */
type Step = AuditStep | 'pdf';

export interface AuditsSummary {
  /** Audits with something running. */
  readonly running: number;
  /** Steps done at this look, such as "submit". */
  readonly done: readonly Step[];
  /** Stored files of deleted audits that were removed. */
  readonly files: number;
}

/** Files of deleted audits are looked for this often; the report is gone for readers at once. */
const FILES_EVERY_MS = 10_000;

export function auditsJob(deps: AuditDeps): (ctx: PipelineContext) => Promise<AuditsSummary> {
  let filesAt = Number.NEGATIVE_INFINITY;
  return async (ctx) => {
    const audits = await dueAudits(ctx.db);
    const now = ctx.now().getTime();
    const work = audits.flatMap((due): { due: DueAudit; step: Step }[] => {
      if (due.pdfState === 'pending') {
        const claimed = due.pdfClaimedAt !== null && now - due.pdfClaimedAt.getTime() < AUDIT_PDF_STALE_MS;
        return claimed ? [] : [{ due, step: 'pdf' }];
      }
      const progress = { ...due, startedAt: due.startedAt ?? due.createdAt };
      return auditSteps(progress, ctx.now()).map((step) => ({ due, step }));
    });
    const files = now - filesAt >= FILES_EVERY_MS;
    if (files) filesAt = now;

    // One audit's trouble, or one step's, never holds up another.
    const [removed, results] = await Promise.all([
      files ? removeFiles(ctx, deps) : Promise.resolve(0),
      Promise.allSettled(work.map(({ due, step }) => runStep(ctx, deps, due, step))),
    ]);
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason as Error] : [],
    );
    // The job fails so Sentry hears of it; what can be tried again is already due at the next look.
    if (failures.length === 1) throw failures[0]!;
    if (failures.length > 1) throw new AggregateError(failures, 'several audit steps failed');
    return {
      running: audits.length,
      done: results.flatMap((result, index) =>
        result.status === 'fulfilled' && result.value ? [work[index]!.step] : [],
      ),
      files: removed,
    };
  };
}

/** True when this look did the step, false when another has it or it was already done. */
async function runStep(ctx: PipelineContext, deps: AuditDeps, due: DueAudit, step: Step): Promise<boolean> {
  try {
    switch (step) {
      case 'prepare':
        return await stage(ctx, due, (attempt) => prepareAudit(ctx, deps, due, attempt));
      case 'submit':
        return await stage(ctx, due, () => submitAudit(ctx, due));
      case 'score':
        return await stage(ctx, due, (attempt) => scoreAudit(ctx, deps, due, attempt));
      case 'pdf':
        return await printAudit(ctx, deps, due.id);
      // These are marked in the database as they start, so each happens once.
      case 'live':
        await askAgainLive(ctx, deps, due);
        return true;
      case 'pages':
        await readPagesAhead(ctx, deps, due);
        return true;
      case 'close':
        await endCollection(ctx, due);
        return true;
    }
  } catch (error) {
    throw new Error(
      `audit ${due.id}: the ${step} step failed (${error instanceof Error ? error.message : 'error'})`,
      { cause: error },
    );
  }
}

/**
 * Runs a stage that one worker takes at a time. One that fails is tried again at the next look, three
 * times in all; then the audit stops and does not count against the plan. A stage whose worker died
 * with it counts as a try, so an audit that brings the worker down stops too.
 */
async function stage(
  ctx: PipelineContext,
  due: DueAudit,
  work: (attempt: number) => Promise<void>,
): Promise<boolean> {
  const now = ctx.now();
  if (due.stageClaimedAt !== null && now.getTime() - due.stageClaimedAt.getTime() < AUDIT_STAGE_STALE_MS)
    return false;
  const attempt = await claimAuditStage(ctx.db, due, now);
  if (attempt === null) return false;
  if (attempt > AUDIT_STAGE_ATTEMPTS) {
    await failAudit(ctx.db, due.id, 'stopped', now);
    return true;
  }
  try {
    await work(attempt);
    return true;
  } catch (error) {
    if (attempt >= AUDIT_STAGE_ATTEMPTS) await failAudit(ctx.db, due.id, 'stopped', ctx.now());
    else await releaseAuditStage(ctx.db, due);
    throw error;
  }
}

/** Removes the stored files of deleted audits (section 4.6); one that fails is tried again later. */
async function removeFiles(ctx: PipelineContext, deps: AuditDeps): Promise<number> {
  const keys = await filesToDelete(ctx.db);
  if (keys.length === 0) return 0;
  const removed: string[] = [];
  const failed: string[] = [];
  for (const key of keys) {
    try {
      await deps.files.deleteFile(key);
      removed.push(key);
    } catch (error) {
      failed.push(key);
      ctx.log.warn(
        `audits: a stored file was not removed (${error instanceof Error ? error.message : 'error'})`,
      );
    }
  }
  await settleDeletedFiles(ctx.db, { removed, failed });
  return removed.length;
}
