import { uniqueKey, type ParsedAnswer } from '@cq/adapters';
import { splitCostEvenly } from '@cq/core';
import { refreshChecks } from './checks';
import { atomic, iso, type Db } from './db';
import type { CollectTarget } from './tasks';

/** One link that received the answer, for the extraction job of its project (step 05). */
export interface AnsweredLink {
  readonly linkId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly checkId: string | null;
  readonly auditId: string | null;
}

export interface StoreAnswerInput {
  readonly task: CollectTarget;
  readonly parsed: ParsedAnswer;
  /** Where the raw response was written first (SP-12). */
  readonly rawObjectKey: string;
  readonly rawBytes: number;
  /** What the task cost when it was posted (decision S04-02). */
  readonly costMicros: number;
  /**
   * DataForSEO's id of the Live call that gave this answer (step 10): the task takes it, so a
   * screenshot of the answer shows this one, and the first request's own answer is not collected.
   */
  readonly liveTaskId?: string;
  readonly now: Date;
}

export interface StoredAnswer {
  readonly answerId: string;
  /** False when the task's answer was already stored (a repeated pingback or sweep). */
  readonly created: boolean;
  /** Links answered by this call, so extraction is queued once per project. */
  readonly answered: readonly AnsweredLink[];
}

/**
 * Stores one task's answer in the common record, marks the task collected, gives the answer to
 * every link waiting for it, splits its cost across them and updates their checks, in one
 * transaction (section 4.4). Storing the same task twice changes nothing.
 */
export async function storeAnswer(db: Db, input: StoreAnswerInput): Promise<StoredAnswer> {
  const { task, parsed, now } = input;
  return atomic(db, async (tx) => {
    const [inserted] = await tx<{ id: string }[]>`
      insert into public.answers (
        task_id, provider, engine, model_label, location_code, language_code, device, captured_at,
        prompt_text, cache_key, run_index, status, status_code, status_message, markdown, citations,
        fanout_queries, provider_brand_entities, local_businesses, searched_domains, check_url,
        raw_object_key, raw_bytes, cost_micros, currency)
      values (
        ${task.id}, ${parsed.provider}, ${task.engine}, ${parsed.model_label}, ${task.location_code},
        ${task.language_code}, ${task.device}, ${parsed.captured_at ?? iso(now)}, ${task.prompt_text},
        ${task.cache_key}, ${task.run_index}, ${parsed.status}, ${parsed.status_code}, ${parsed.status_message},
        ${parsed.markdown}, ${tx.json(toJson(parsed.citations))}, ${tx.array([...parsed.fanout_queries])}::text[],
        ${tx.json(toJson(parsed.provider_brand_entities))}, ${tx.json(toJson(parsed.local_businesses))},
        ${tx.array([...parsed.searched_domains])}::text[], ${parsed.check_url}, ${input.rawObjectKey},
        ${input.rawBytes},
        -- A Live re-request adds to its task's cost while the first answer is on its way (step 10).
        greatest(${input.costMicros}::bigint, (select t.cost_micros from public.tasks t where t.id = ${task.id})),
        'USD')
      on conflict (task_id) do nothing
      returning id`;
    const answerId =
      inserted?.id ??
      (await tx<{ id: string }[]>`select id from public.answers where task_id = ${task.id}`)[0]?.id;
    if (!answerId) throw new Error('the answer was neither stored nor found');

    // A task adopted by its tag never learned what its post cost: it takes the answer's cost.
    const live = inserted ? (input.liveTaskId ?? null) : null;
    await tx`
      update public.tasks
      set state = 'collected', fetched_at = ${iso(now)}, status_code = ${parsed.status_code},
          status_message = ${parsed.status_message},
          cost_micros = case when cost_micros = 0 then ${input.costMicros}::bigint else cost_micros end,
          provider_task_id = coalesce(${live}::text, provider_task_id),
          posted_at = case when ${live}::text is null then posted_at else coalesce(posted_at, ${iso(now)}::timestamptz) end
      where id = ${task.id}`;
    const answered = await tx<AnsweredLink[]>`
      update public.answer_links
      set answer_id = ${answerId}, answered_at = ${iso(now)}
      where task_id = ${task.id} and answer_id is null
      returning id as "linkId", workspace_id as "workspaceId", project_id as "projectId", check_id as "checkId",
                audit_id as "auditId"`;
    await splitAnswerCosts(tx, [answerId]);
    await refreshChecks(
      tx,
      answered.flatMap((link) => (link.checkId ? [link.checkId] : [])),
      now,
    );
    return { answerId, created: inserted !== undefined, answered: [...answered] };
  });
}

/** JSON for a jsonb column: the adapters' records are plain data. */
function toJson(value: unknown): Parameters<Db['json']>[0] {
  return JSON.parse(JSON.stringify(value)) as Parameters<Db['json']>[0];
}

/**
 * Records usage for every link to an answer: one answer per linked project for the meter (step
 * 15), and the answer's cost split evenly across the links for the founders' cost view (section
 * 4.8). Re-run whenever a link is added, it rewrites the split; each event is keyed by its link.
 */
export async function splitAnswerCosts(db: Db, answerIds: readonly string[]): Promise<void> {
  if (answerIds.length === 0) return;
  const links = await db<{ id: string; answer_id: string; cost_micros: number }[]>`
    select l.id, l.answer_id, a.cost_micros::float8 as cost_micros
    from public.answer_links l
    join public.answers a on a.id = l.answer_id
    where l.answer_id = any(${db.array([...new Set(answerIds)])}::uuid[])
    order by l.answer_id, l.created_at, l.id`;
  if (links.length === 0) return;
  const byAnswer = new Map<string, { id: string; cost_micros: number }[]>();
  for (const link of links) byAnswer.set(link.answer_id, [...(byAnswer.get(link.answer_id) ?? []), link]);
  const shares = [...byAnswer.values()].flatMap((own) => {
    const split = splitCostEvenly(own[0]?.cost_micros ?? 0, own.length);
    return own.map((link, index) => ({ link_id: link.id, share: split[index] ?? 0 }));
  });
  await db`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, answer_id,
                                     source, occurred_at)
    select l.workspace_id, l.project_id, 'answer', 1, s.share, a.currency, l.answer_id,
           'answer_link:' || l.id::text, l.answered_at
    from jsonb_to_recordset(${db.json(shares)}) as s(link_id uuid, share bigint)
    join public.answer_links l on l.id = s.link_id
    join public.answers a on a.id = l.answer_id
    on conflict (source) do update set cost_micros = excluded.cost_micros`;
}

/**
 * The single retry after a search engine error (40101, section 4.5): a second attempt of the same
 * shared unit, which the waiting links move to. The first attempt ends as failed. Returns the new
 * task's id; asking twice makes one retry.
 */
export async function retryAfterSearchError(
  db: Db,
  task: CollectTarget,
  status: { readonly code: number; readonly message: string | null },
  now: Date,
): Promise<string> {
  if (task.attempt >= 2) throw new RangeError('a task is retried once');
  return atomic(db, async (tx) => {
    const key = uniqueKey(task.cache_key, task.run_index, task.attempt + 1);
    const [created] = await tx<{ id: string }[]>`
      insert into public.tasks (unique_key, provider, engine, queue, run_index, attempt, retry_of, cache_key,
                                prompt_text, location_code, language_code, device)
      values (${key}, ${task.provider}, ${task.engine}, ${task.queue}, ${task.run_index}, ${task.attempt + 1},
              ${task.id}, ${task.cache_key}, ${task.prompt_text}, ${task.location_code}, ${task.language_code},
              ${task.device})
      on conflict (unique_key) do nothing
      returning id`;
    const retryId =
      created?.id ??
      (await tx<{ id: string }[]>`select id from public.tasks where unique_key = ${key}`)[0]?.id;
    if (!retryId) throw new Error('the retry task was neither created nor found');
    await tx`
      update public.tasks
      set state = 'failed', fetched_at = ${iso(now)}, status_code = ${status.code}, status_message = ${status.message}
      where id = ${task.id} and state <> 'collected'`;
    await tx`
      update public.answer_links set task_id = ${retryId}
      where task_id = ${task.id} and answer_id is null`;
    return retryId;
  });
}
