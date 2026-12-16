import {
  claimSetupRequests,
  failSetupRequest,
  finishSetupRequest,
  forgetSetupRequests,
  retrySetupRequest,
  SETUP_MAX_ATTEMPTS,
  type ClaimedSetupRequest,
  type Db,
  type MeteredCall,
} from '@cq/db/pipeline';
import type { SiteCheck } from '@cq/onboarding';
import type { SiteRequest } from './site-check';
import { BadSetupRequest, type Suggested } from './suggest';

/**
 * The setup job (step 07 section 4.2): every two seconds, take the waiting requests guided setup
 * filed and answer them, a few at a time, so a person sees their domain checked within seconds.
 * A check that throws goes back in the queue, three attempts in all, then is marked failed; one
 * whose worker stopped mid-way is taken again after two minutes. A request whose params cannot be
 * used fails at once.
 */

/** Requests answered by one run; the fetch queue runs several runs at once. */
export const SETUP_BATCH = 5;
/** Old requests are forgotten about once an hour. */
const FORGET_EVERY_MS = 3_600_000;

export interface SetupDeps {
  readonly db: Db;
  readonly checkSite: (request: SiteRequest) => Promise<SiteCheck>;
  /** The LLM's check of brand names (`aliases` requests). */
  readonly checkNames?: (request: ClaimedSetupRequest) => Promise<Suggested>;
  /** The facts sheet read from a site (`facts` requests). */
  readonly suggestFacts?: (request: ClaimedSetupRequest) => Promise<Suggested>;
  readonly now: () => Date;
  readonly log: Pick<Console, 'warn'>;
}

interface Answer {
  readonly result: unknown;
  readonly calls: readonly MeteredCall[];
}

async function answer(deps: SetupDeps, request: ClaimedSetupRequest): Promise<Answer> {
  switch (request.kind) {
    case 'domain':
    case 'rival':
      return { result: await deps.checkSite({ ...request, kind: request.kind }), calls: [] };
    case 'aliases':
    case 'facts': {
      const run = request.kind === 'aliases' ? deps.checkNames : deps.suggestFacts;
      if (!run) throw new BadSetupRequest(`this worker does not answer ${request.kind} requests`);
      const suggested = await run(request);
      return {
        result: suggested.result,
        // Unique per attempt: every call made is metered once (F8-21).
        calls: suggested.calls.map((call, index) => ({
          costMicros: call.costMicros,
          source: `llm_call:setup:${request.id}:${request.attempts}:${index}`,
        })),
      };
    }
  }
}

export interface SetupRun {
  readonly claimed: number;
  readonly done: number;
  readonly failed: number;
  readonly forgotten: number;
}

/**
 * The job, with its own clock for forgetting old requests: the worker makes one, and each test
 * makes its own.
 */
export function setupJob(deps: SetupDeps): () => Promise<SetupRun> {
  let lastForget = Number.NEGATIVE_INFINITY;
  return async () => {
    const claimed = await claimSetupRequests(deps.db, deps.now(), SETUP_BATCH);
    const outcomes = await Promise.all(
      claimed.map(async (request) => {
        try {
          const { result, calls } = await answer(deps, request);
          await finishSetupRequest(deps.db, request.id, result, deps.now(), calls);
          return 'done' as const;
        } catch (error) {
          deps.log.warn(
            `setup: request ${request.id} failed (${error instanceof Error ? error.message : 'error'})`,
          );
          if (error instanceof BadSetupRequest || request.attempts >= SETUP_MAX_ATTEMPTS) {
            await failSetupRequest(deps.db, request.id, deps.now());
            return 'failed' as const;
          }
          await retrySetupRequest(deps.db, request.id);
          return 'retry' as const;
        }
      }),
    );
    let forgotten = 0;
    const now = deps.now();
    if (now.getTime() - lastForget >= FORGET_EVERY_MS) {
      lastForget = now.getTime();
      forgotten = await forgetSetupRequests(deps.db, now);
    }
    return {
      claimed: claimed.length,
      done: outcomes.filter((outcome) => outcome === 'done').length,
      failed: outcomes.filter((outcome) => outcome === 'failed').length,
      forgotten,
    };
  };
}
