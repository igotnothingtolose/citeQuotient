import {
  claimSourceRequests,
  computeSources,
  currentNoiseParams,
  failSourceRequest,
  filePageChecks,
  fileSiteChecks,
  forgetSourceRequests,
  measureFixes,
  retrySourceRequest,
  SOURCE_MAX_ATTEMPTS,
  sourcesDue,
  type ClaimedSourceRequest,
  type MeteredCall,
} from '@cq/db/pipeline';
import { pageKey } from '../audit/pages';
import { writeBrief } from './brief';
import type { SourceDeps } from './deps';
import { checkPage } from './page';
import { settledKeys, sourceProject, type SourceProject } from './project';
import { checkOwnSite } from './site';

/**
 * The jobs of source gaps and fixes (step 12). Every minute `sources-due` counts what the answers cite
 * for the projects with new metrics, asks for the pages and sites due to be read, and measures the
 * fixes that are being watched. Every few seconds `source-work-due` does what was asked for, by the
 * schedule or by a person: a cited page, the client's own site or a brief.
 */

/** Projects counted in one run; the rest wait for the next minute. */
export const PROJECTS_PER_RUN = 5;
/** Requests one run works on, and the runs that go on at once in a worker. */
export const SOURCE_BATCH = 4;
export const SOURCE_RUNS = 2;
/** One more run is for what people ask for, so a brief never waits behind a day's pages. */
export const PEOPLE_RUNS = 1;
/** Old requests are forgotten about once an hour. */
const FORGET_EVERY_MS = 3_600_000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : 'error');

// Counting ------------------------------------------------------------------------------------------

export interface SourcesRun {
  readonly projects: number;
  /** Cited pages and own sites asked for. */
  readonly pages: number;
  readonly sites: number;
  /** Fixes measured, and those whose evidence now supports "Won". */
  readonly measured: number;
  readonly suggested: number;
}

export async function countSources(
  deps: Pick<SourceDeps, 'db' | 'models' | 'now' | 'log'>,
): Promise<SourcesRun> {
  const { db } = deps;
  const sites = await fileSiteChecks(db, deps.now());
  const noise = await currentNoiseParams(db);
  const run = { projects: 0, pages: 0 };
  const errors: unknown[] = [];
  for (const due of await sourcesDue(db, deps.now(), PROJECTS_PER_RUN)) {
    try {
      const counted = await computeSources(db, due.projectId, deps.now(), pageKey, noise);
      run.projects += 1;
      // The pages of a project that is not tracked now wait until it goes on.
      const project = counted && due.tracked ? await sourceProject(db, due.projectId) : null;
      if (project)
        run.pages += await filePageChecks(
          db,
          due,
          settledKeys(project.key, deps.models.current !== null),
          deps.now(),
        );
    } catch (error) {
      // One project's trouble does not keep the others waiting.
      deps.log.warn(`sources: project ${due.projectId} was not counted (${messageOf(error)})`);
      errors.push(error);
    }
  }
  const fixes = await measureFixes(db, deps.now(), { noise });
  if (errors.length > 0) throw errors[0];
  return { ...run, sites, ...fixes };
}

// What was asked for --------------------------------------------------------------------------------

export interface SourceWorkRun {
  readonly claimed: number;
  readonly done: number;
  readonly failed: number;
  readonly forgotten: number;
}

const WORK: Readonly<
  Record<
    ClaimedSourceRequest['kind'],
    (
      deps: SourceDeps,
      request: ClaimedSourceRequest,
      project: SourceProject,
      calls: MeteredCall[],
    ) => Promise<void>
  >
> = { page_check: checkPage, site_check: checkOwnSite, brief: writeBrief };

/** What the screens say of a request that failed three times for a reason of ours. */
export const SOURCE_FAILURES: Readonly<Record<ClaimedSourceRequest['kind'], string>> = {
  page_check: 'The page could not be checked. It is tried again tomorrow.',
  site_check: 'The site could not be checked. Try again later.',
  brief: 'The brief could not be written. Try again later.',
};

/**
 * The job, with its own count of runs and its own clock for forgetting: the worker makes one. An error
 * that ended a request is thrown once the rest is done, so the founders hear of it.
 */
export function sourceWorkJob(deps: SourceDeps): () => Promise<SourceWorkRun> {
  const { db } = deps;
  const inTurn = turns();
  let running = 0;
  let lastForget = Number.NEGATIVE_INFINITY;

  const work = async (
    request: ClaimedSourceRequest,
    project: Promise<SourceProject | null>,
    errors: unknown[],
  ): Promise<'done' | 'failed' | 'retry'> => {
    const calls: MeteredCall[] = [];
    try {
      const known = await project;
      if (!known) {
        await failSourceRequest(
          db,
          request.id,
          'This project has no client to look for yet.',
          [],
          deps.now(),
        );
        return 'failed';
      }
      await WORK[request.kind](deps, request, known, calls);
      return 'done';
    } catch (error) {
      deps.log.warn(`sources: ${request.kind} ${request.id} failed (${messageOf(error)})`);
      if (request.attempts >= SOURCE_MAX_ATTEMPTS) {
        await failSourceRequest(db, request.id, SOURCE_FAILURES[request.kind], calls, deps.now());
        errors.push(error);
        return 'failed';
      }
      await retrySourceRequest(db, request.id, calls, deps.now());
      return 'retry';
    }
  };

  return async () => {
    if (running >= SOURCE_RUNS + PEOPLE_RUNS) return { claimed: 0, done: 0, failed: 0, forgotten: 0 };
    const peoples = running >= SOURCE_RUNS;
    running += 1;
    try {
      const claimed = await claimSourceRequests(db, deps.now(), SOURCE_BATCH, { peoples });
      const projects = new Map<string, Promise<SourceProject | null>>();
      const projectOf = (id: string): Promise<SourceProject | null> => {
        const loading = projects.get(id) ?? sourceProject(db, id);
        projects.set(id, loading);
        return loading;
      };
      const errors: unknown[] = [];
      const outcomes = await Promise.all(
        claimed.map((request) => {
          const doIt = () => work(request, projectOf(request.projectId), errors);
          // Pages of one site one after another: we are its guest.
          return request.site === null ? doIt() : inTurn(request.site, doIt);
        }),
      );
      let forgotten = 0;
      const now = deps.now();
      if (now.getTime() - lastForget >= FORGET_EVERY_MS) {
        lastForget = now.getTime();
        forgotten = await forgetSourceRequests(db, now);
      }
      if (errors.length > 0) throw errors[0];
      return {
        claimed: claimed.length,
        done: outcomes.filter((outcome) => outcome === 'done').length,
        failed: outcomes.filter((outcome) => outcome === 'failed').length,
        forgotten,
      };
    } finally {
      running -= 1;
    }
  };
}

/** Lets pieces of work under one key run one at a time, in the order they came. */
export function turns(): <T>(key: string, work: () => Promise<T>) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const mine = (last.get(key) ?? Promise.resolve()).then(work, work);
    last.set(key, mine);
    try {
      return await mine;
    } finally {
      if (last.get(key) === mine) last.delete(key);
    }
  };
}
