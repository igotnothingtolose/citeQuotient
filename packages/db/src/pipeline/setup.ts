import { iso, MINUTE_MS, type Db } from './db';

/**
 * Guided setup's requests to the worker (step 07 section 4.2): the web app files them, the setup
 * job takes pending ones, runs the check and writes the verdict. A request whose worker stopped
 * mid-way is taken again after two minutes, three times at most; requests are kept 7 days.
 */

export type SetupRequestKind = 'domain' | 'rival';

export interface ClaimedSetupRequest {
  readonly id: string;
  readonly workspaceId: string;
  readonly kind: SetupRequestKind;
  readonly input: string;
  /** This attempt's number, from 1. */
  readonly attempts: number;
}

/** A request left running this long is taken again. */
export const SETUP_STALE_MS = 2 * MINUTE_MS;
export const SETUP_MAX_ATTEMPTS = 3;
export const SETUP_KEEP_DAYS = 7;

/**
 * Takes up to `limit` waiting requests, oldest first, and marks them running. Requests abandoned
 * after their last attempt are marked failed first, so the screens stop waiting for them.
 */
export async function claimSetupRequests(db: Db, now: Date, limit: number): Promise<ClaimedSetupRequest[]> {
  const staleBefore = iso(new Date(now.getTime() - SETUP_STALE_MS));
  await db`
    update public.setup_requests set state = 'failed', finished_at = ${iso(now)}
    where state = 'running' and started_at <= ${staleBefore} and attempts >= ${SETUP_MAX_ATTEMPTS}`;
  const rows = await db<
    {
      id: string;
      workspace_id: string;
      kind: SetupRequestKind;
      input: string;
      attempts: number;
      created_at: Date;
    }[]
  >`
    update public.setup_requests set state = 'running', started_at = ${iso(now)}, attempts = attempts + 1
    where id in (
      select id from public.setup_requests
      where state = 'pending' or (state = 'running' and started_at <= ${staleBefore})
      order by created_at, id
      limit ${limit}
      for update skip locked)
    returning id, workspace_id, kind, input, attempts, created_at`;
  // An update returns its rows in no particular order: oldest first, as they were chosen.
  rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id));
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    kind: row.kind,
    input: row.input,
    attempts: Number(row.attempts),
  }));
}

/** Stores a request's result; false when it was no longer running (another attempt finished it). */
export async function finishSetupRequest(db: Db, id: string, result: unknown, now: Date): Promise<boolean> {
  const rows = await db`
    update public.setup_requests
    set state = 'done', result = ${db.json(result as Parameters<Db['json']>[0])}, finished_at = ${iso(now)}
    where id = ${id} and state = 'running'
    returning id`;
  return rows.length === 1;
}

/** A request whose attempt failed, back in the queue for the next run. */
export async function retrySetupRequest(db: Db, id: string): Promise<void> {
  await db`update public.setup_requests set state = 'pending' where id = ${id} and state = 'running'`;
}

/** A request that failed its last attempt: the screens say it could not be checked. */
export async function failSetupRequest(db: Db, id: string, now: Date): Promise<void> {
  await db`
    update public.setup_requests set state = 'failed', finished_at = ${iso(now)}
    where id = ${id} and state = 'running'`;
}

/** Forgets requests older than 7 days; returns how many. */
export async function forgetSetupRequests(db: Db, now: Date): Promise<number> {
  const before = iso(new Date(now.getTime() - SETUP_KEEP_DAYS * 24 * 60 * MINUTE_MS));
  const rows = await db`delete from public.setup_requests where created_at < ${before} returning id`;
  return rows.length;
}
