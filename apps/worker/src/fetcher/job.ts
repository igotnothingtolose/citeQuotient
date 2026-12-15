import { UnrecoverableError } from 'bullmq';
import { fetchPage, type FetcherDeps, type FetchPageRequest, type FetchPageResult } from './fetcher';

/**
 * A `fetch-page` job on the `fetch` queue, as steps 07, 10 and 12 add them: the page to read and,
 * when it is read for a workspace, who gets the usage event and the name that keeps it to one.
 */
export interface FetchJobData {
  readonly url: string;
  readonly workspaceId?: string;
  readonly projectId?: string | null;
  readonly usageSource?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Checks a job's data; a job that can never succeed fails at once instead of being retried. */
export function parseFetchJob(data: unknown): FetchPageRequest {
  if (typeof data !== 'object' || data === null) throw new UnrecoverableError('a fetch-page job needs data');
  const { url, workspaceId, projectId, usageSource } = data as Record<string, unknown>;
  if (typeof url !== 'string' || url === '' || url.length > 4096) {
    throw new UnrecoverableError('a fetch-page job needs the page URL');
  }
  if (workspaceId === undefined) return { url };
  if (typeof workspaceId !== 'string' || !UUID.test(workspaceId)) {
    throw new UnrecoverableError('a fetch-page job names its workspace by id');
  }
  if (
    projectId !== undefined &&
    projectId !== null &&
    (typeof projectId !== 'string' || !UUID.test(projectId))
  ) {
    throw new UnrecoverableError('a fetch-page job names its project by id');
  }
  if (typeof usageSource !== 'string' || usageSource === '' || usageSource.length > 200) {
    throw new UnrecoverableError('a fetch-page job for a workspace names its usage source');
  }
  return { url, workspaceId, projectId: projectId ?? null, usageSource };
}

export function fetchPageJob(deps: FetcherDeps, data: unknown): Promise<FetchPageResult> {
  return fetchPage(deps, parseFetchJob(data));
}
