import type { Engine } from '@cq/core';
import { atomic, iso, MINUTE_MS, type Db } from './db';
import type { MeteredCall } from './extractions';

/**
 * Screenshots on request (step 09 section 4.3; F3-12): members file them from the evidence card,
 * the screenshot job takes pending ones, asks DataForSEO for the results page and keeps the image
 * in our own storage. A request whose worker stopped mid-way is taken again after five minutes,
 * twice in all, since each attempt may have been charged; then it is marked failed.
 */

export interface ClaimedScreenshot {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly engine: Engine;
  /** DataForSEO's id of the task behind the answer, or null when it never had one. */
  readonly providerTaskId: string | null;
  readonly postedAt: Date | null;
  /** This attempt's number, from 1. */
  readonly attempts: number;
}

/** A request left running this long is taken again. */
export const SCREENSHOT_STALE_MS = 5 * MINUTE_MS;
export const SCREENSHOT_MAX_ATTEMPTS = 2;

/** What the card says about a request whose last attempt was interrupted. */
export const SCREENSHOT_INTERRUPTED = 'The request was interrupted before the screenshot came back.';

/**
 * Takes up to `limit` waiting requests, oldest first, and marks them running, with what the job
 * needs to know of each answer's task. Requests abandoned after their last attempt are marked
 * failed first, so the card stops waiting for them.
 */
export async function claimScreenshots(db: Db, now: Date, limit: number): Promise<ClaimedScreenshot[]> {
  const staleBefore = iso(new Date(now.getTime() - SCREENSHOT_STALE_MS));
  await db`
    update public.screenshots set state = 'failed', finished_at = ${iso(now)}, failure = ${SCREENSHOT_INTERRUPTED}
    where state = 'running' and started_at <= ${staleBefore} and attempts >= ${SCREENSHOT_MAX_ATTEMPTS}`;
  // Chosen in a CTE, which runs once. Inside `id in (…)` Postgres may run the select again for each row it
  // meets: it then skips the rows just taken, finds others, and goes past the limit.
  const claimed = await db<
    {
      id: string;
      workspace_id: string;
      project_id: string;
      link_id: string;
      attempts: number;
      requested_at: Date;
    }[]
  >`
    with due as (
      select id from public.screenshots
      where state = 'pending' or (state = 'running' and started_at <= ${staleBefore})
      order by requested_at, id
      limit ${limit}
      for update skip locked)
    update public.screenshots s set state = 'running', started_at = ${iso(now)}, attempts = s.attempts + 1
    from due where s.id = due.id
    returning s.id, s.workspace_id, s.project_id, s.link_id, s.attempts, s.requested_at`;
  if (claimed.length === 0) return [];
  const tasks = await db<
    { link_id: string; engine: Engine; provider_task_id: string | null; posted_at: Date | null }[]
  >`
    select l.id as link_id, l.engine, t.provider_task_id, t.posted_at
    from public.answer_links l
    left join public.answers a on a.id = l.answer_id
    left join public.tasks t on t.id = a.task_id
    where l.id = any(${claimed.map((row) => row.link_id)}::uuid[])`;
  const byLink = new Map(tasks.map((row) => [row.link_id, row]));
  // An update returns its rows in no particular order: oldest first, as they were chosen.
  claimed.sort((a, b) => a.requested_at.getTime() - b.requested_at.getTime() || a.id.localeCompare(b.id));
  return claimed.flatMap((row) => {
    const task = byLink.get(row.link_id);
    if (!task) return [];
    return [
      {
        id: row.id,
        workspaceId: row.workspace_id,
        projectId: row.project_id,
        engine: task.engine,
        providerTaskId: task.provider_task_id,
        postedAt: task.posted_at,
        attempts: row.attempts,
      },
    ];
  });
}

export interface StoredScreenshot {
  /** The object key in our storage. */
  readonly key: string;
  readonly type: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly bytes: number;
}

/** Records one call to DataForSEO in the workspace's usage, once (F8-21). */
async function meter(tx: Db, id: string, call: MeteredCall, now: Date): Promise<void> {
  await tx`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source,
                                     occurred_at)
    select workspace_id, project_id, 'screenshot', 1, ${call.costMicros}, 'USD', ${call.source}, ${iso(now)}
    from public.screenshots where id = ${id}
    on conflict (source) do nothing`;
}

/**
 * The image is in our storage: the card shows it. False when the request was no longer running, or was
 * deleted with its workspace: its image, which the deletion could not know of, is then put down for removal.
 */
export async function finishScreenshot(
  db: Db,
  id: string,
  image: StoredScreenshot,
  call: MeteredCall,
  now: Date,
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const rows = await tx<{ id: string }[]>`
      update public.screenshots
      set state = 'done', image_key = ${image.key}, image_type = ${image.type}, image_bytes = ${image.bytes},
          cost_micros = cost_micros + ${call.costMicros}, finished_at = ${iso(now)}
      where id = ${id} and state = 'running'
      returning id`;
    await meter(tx, id, call, now);
    if (rows.length === 1) return true;
    const kept = await tx`select 1 from public.screenshots where id = ${id}`;
    if (kept.length === 0)
      await tx`
        insert into private.files_to_delete (key) values (${image.key}) on conflict (key) do nothing`;
    return false;
  });
}

/**
 * The screenshot could not be taken: `failure` says why on the card. A call DataForSEO answered is
 * metered with what it charged; one it never answered is not.
 */
export async function failScreenshot(
  db: Db,
  id: string,
  failure: string,
  call: MeteredCall | null,
  now: Date,
): Promise<void> {
  await atomic(db, async (tx) => {
    await tx`
      update public.screenshots
      set state = 'failed', failure = ${failure}, finished_at = ${iso(now)},
          cost_micros = cost_micros + ${call?.costMicros ?? 0}
      where id = ${id} and state = 'running'`;
    if (call) await meter(tx, id, call, now);
  });
}

/** An attempt DataForSEO never answered, back in the queue for the next run. */
export async function retryScreenshot(db: Db, id: string): Promise<void> {
  await db`update public.screenshots set state = 'pending' where id = ${id} and state = 'running'`;
}
