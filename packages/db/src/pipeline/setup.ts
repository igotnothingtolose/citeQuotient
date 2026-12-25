import { atomic, iso, MINUTE_MS, type Db } from './db';
import type { MeteredCall } from './extractions';

/**
 * Guided setup's requests to the worker (step 07 section 4.2): the web app files them, the setup
 * job takes pending ones, runs the check or asks the LLM, and writes the answer. A request whose
 * worker stopped mid-way is taken again after two minutes, three times at most; requests are kept
 * 7 days.
 */

export type SetupRequestKind = 'domain' | 'rival' | 'aliases' | 'facts';

export interface ClaimedSetupRequest {
  readonly id: string;
  readonly workspaceId: string;
  readonly kind: SetupRequestKind;
  readonly input: string;
  /** What an alias or facts request asks about, as filed: data to check before use. */
  readonly params: unknown;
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
  // Chosen in a CTE, which runs once. Inside `id in (…)` Postgres may run the select again for each row it
  // meets: it then skips the rows just taken, finds others, and goes past the limit.
  const rows = await db<
    {
      id: string;
      workspace_id: string;
      kind: SetupRequestKind;
      input: string;
      params: unknown;
      attempts: number;
      created_at: Date;
    }[]
  >`
    with due as (
      select id from public.setup_requests
      where state = 'pending' or (state = 'running' and started_at <= ${staleBefore})
      order by created_at, id
      limit ${limit}
      for update skip locked)
    update public.setup_requests r set state = 'running', started_at = ${iso(now)}, attempts = r.attempts + 1
    from due where r.id = due.id
    returning r.id, r.workspace_id, r.kind, r.input, r.params, r.attempts, r.created_at`;
  // An update returns its rows in no particular order: oldest first, as they were chosen.
  rows.sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id));
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    kind: row.kind,
    input: row.input,
    params: row.params,
    attempts: Number(row.attempts),
  }));
}

/**
 * Stores a request's result, with a usage event for each LLM call it made (F8-21), in one
 * transaction; false when it was no longer running (another attempt finished it). The calls are
 * metered either way: they were made.
 */
export async function finishSetupRequest(
  db: Db,
  id: string,
  result: unknown,
  now: Date,
  calls: readonly MeteredCall[] = [],
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const rows = await tx<{ id: string }[]>`
      update public.setup_requests
      set state = 'done', result = ${tx.json(result as Parameters<Db['json']>[0])}, finished_at = ${iso(now)}
      where id = ${id} and state = 'running'
      returning id`;
    for (const call of calls) {
      await tx`
        insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source,
                                         occurred_at)
        select workspace_id, null, 'llm_call', 1, ${call.costMicros}, 'USD', ${call.source}, ${iso(now)}
        from public.setup_requests where id = ${id}
        on conflict (source) do nothing`;
    }
    return rows.length === 1;
  });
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
