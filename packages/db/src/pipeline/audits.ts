import { createHash, randomBytes } from 'node:crypto';
import { cacheKey, promptForKey, uniqueKey, type AnswerRequest } from '@cq/adapters';
import {
  AUDIT_LINK_DAYS,
  ENGINES,
  RUNS_PER_CHECK,
  storableText,
  type AnswerStatus,
  type AuditPdfState,
  type AuditState,
  type Engine,
  type ExtractionStatus,
  type FactField,
  type Language,
  type Market,
} from '@cq/core';
import { splitAnswerCosts } from './answers';
import { HOUR_MS, MINUTE_MS, atomic, iso, type Db } from './db';
import type { AnswerForExtraction, MeteredCall } from './extractions';
import { questionOf } from './schedule';
import { COLLECT_TARGET, type CollectTarget } from './tasks';

/**
 * The instant audit's database work (step 10 sections 4.1, 4.5 and 4.6): which audits have something
 * due, the stages a worker takes, the answers they ask for, and the published report. Service
 * connection only (workers).
 *
 * An audit has 240 answers, ten minutes, and a database some 60 ms away (Railway in Singapore,
 * Supabase in Mumbai; FD-20), so the steps every audit waits for work on all its rows in one
 * statement instead of one by one.
 */

/** A stage another worker took this long ago and never finished is taken again. */
export const AUDIT_STAGE_STALE_MS = 2.5 * MINUTE_MS;
/** A stage that failed this many times stops the audit. */
export const AUDIT_STAGE_ATTEMPTS = 3;
/** Printing a PDF takes seconds; one left this long is tried again. */
export const AUDIT_PDF_STALE_MS = 2 * MINUTE_MS;
export const AUDIT_PDF_ATTEMPTS = 3;

/** Page and answer text cut to a length can hold characters jsonb refuses, so they are dropped. */
const json = (db: Db, value: unknown) =>
  db.json(
    JSON.parse(
      JSON.stringify(value, (_key, each: unknown) => (typeof each === 'string' ? storableText(each) : each)),
    ) as Parameters<Db['json']>[0],
  );

/** Whole seconds from an audit's start, for its timing log. */
const secondsFrom = (start: Date, now: Date): number =>
  Math.max(0, Math.round((now.getTime() - start.getTime()) / 1000));

// What is due ---------------------------------------------------------------------------------------

/** An audit the worker has something to do for, with how far its answers have come. */
export interface DueAudit {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly state: AuditState;
  readonly createdAt: Date;
  /** Null while an audit whose questions are edited first has not been run. */
  readonly startedAt: Date | null;
  readonly submittedAt: Date | null;
  readonly liveAt: Date | null;
  readonly pagesAt: Date | null;
  readonly closedAt: Date | null;
  readonly stageClaimedAt: Date | null;
  readonly stageAttempts: number;
  readonly pdfState: AuditPdfState;
  readonly pdfAttempts: number;
  readonly pdfClaimedAt: Date | null;
  readonly requested: number;
  /** Answers that came back, "no answer" and "no AI Overview" included. */
  readonly answered: number;
  /** Requests that ended without one: refused, or a search error twice. */
  readonly failed: number;
  readonly extracted: number;
}

interface DueRow {
  id: string;
  workspace_id: string;
  project_id: string;
  state: AuditState;
  created_at: Date;
  started_at: Date | null;
  submitted_at: Date | null;
  live_at: Date | null;
  pages_at: Date | null;
  closed_at: Date | null;
  stage_claimed_at: Date | null;
  stage_attempts: number;
  pdf_state: AuditPdfState;
  pdf_attempts: number;
  pdf_claimed_at: Date | null;
  requested: number;
  answered: number;
  failed: number;
  extracted: number;
}

/** Audits being drafted, collected or scored, and published ones whose PDF is to be printed. */
export async function dueAudits(db: Db, limit = 100): Promise<DueAudit[]> {
  const rows = await db<DueRow[]>`
    select a.id, a.workspace_id, a.project_id, a.state, a.created_at, a.started_at, a.submitted_at, a.live_at,
           a.pages_at, a.closed_at, a.stage_claimed_at, a.stage_attempts, a.pdf_state, a.pdf_attempts,
           a.pdf_claimed_at, coalesce(c.requested, 0)::int as requested, coalesce(c.answered, 0)::int as answered,
           coalesce(c.failed, 0)::int as failed, coalesce(c.extracted, 0)::int as extracted
    from public.audits a
    left join lateral (
      select sum(n.requested) as requested, sum(n.answered) as answered, sum(n.failed) as failed,
             sum(n.extracted) as extracted
      from private.audit_counts(a.id) n
    ) c on a.state in ('collecting', 'scoring')
    where a.state in ('drafting', 'collecting', 'scoring') or a.pdf_state = 'pending'
    order by a.created_at, a.id
    limit ${limit}`;
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    state: row.state,
    createdAt: row.created_at,
    startedAt: row.started_at,
    submittedAt: row.submitted_at,
    liveAt: row.live_at,
    pagesAt: row.pages_at,
    closedAt: row.closed_at,
    stageClaimedAt: row.stage_claimed_at,
    stageAttempts: Number(row.stage_attempts),
    pdfState: row.pdf_state,
    pdfAttempts: Number(row.pdf_attempts),
    pdfClaimedAt: row.pdf_claimed_at,
    requested: row.requested,
    answered: row.answered,
    failed: row.failed,
    extracted: row.extracted,
  }));
}

/** A question of an audit, as `audits.questions` keeps it. */
export interface AuditQuestionRow {
  readonly text: string;
  readonly intent: string;
  readonly branded: boolean;
  /** Its prompt, once the audit's project has it; questions taken over from an earlier audit do not yet. */
  readonly prompt_id?: string;
}

/** What an audit was asked to do, and what its stages have found so far. */
export interface AuditDetails {
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly domain: string;
  readonly brandName: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  readonly rivals: readonly string[];
  readonly questionCount: number;
  readonly questions: readonly AuditQuestionRow[];
  readonly state: AuditState;
  readonly startedAt: Date | null;
  readonly closedAt: Date | null;
  readonly answersRequested: number | null;
  readonly answersReturned: number | null;
  /** The site check's findings (`SiteRead` in `@cq/audit`); null until they are in. */
  readonly site: unknown;
  readonly timing: Readonly<Record<string, unknown>>;
  /** Every domain given for the prospect, the first one first, with where each ended up. */
  readonly domains: readonly { readonly domain: string; readonly finalDomain: string | null }[];
}

export async function auditDetails(db: Db, auditId: string): Promise<AuditDetails | null> {
  const [row] = await db<
    {
      id: string;
      workspace_id: string;
      project_id: string;
      created_by: string | null;
      created_at: Date;
      domain: string;
      brand_name: string;
      category: string;
      market: Market;
      language: Language;
      rivals: string[];
      question_count: number;
      questions: AuditQuestionRow[];
      state: AuditState;
      started_at: Date | null;
      closed_at: Date | null;
      answers_requested: number | null;
      answers_returned: number | null;
      site: unknown;
      timing: Record<string, unknown>;
      domains: { domain: string; final_domain: string | null }[] | null;
    }[]
  >`
    select a.id, a.workspace_id, a.project_id, a.created_by, a.created_at, a.domain, a.brand_name, a.category,
           a.market, a.language, a.rivals, a.question_count, a.questions, a.state, a.started_at, a.closed_at,
           a.answers_requested, a.answers_returned, a.site, a.timing,
           (select jsonb_agg(jsonb_build_object('domain', d.domain, 'final_domain', d.final_domain)
                             order by d.is_primary desc, d.created_at, d.domain)
            from public.project_domains d where d.project_id = a.project_id) as domains
    from public.audits a where a.id = ${auditId}`;
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    domain: row.domain,
    brandName: row.brand_name,
    category: row.category,
    market: row.market,
    language: row.language,
    rivals: row.rivals,
    questionCount: Number(row.question_count),
    questions: row.questions,
    state: row.state,
    startedAt: row.started_at,
    closedAt: row.closed_at,
    answersRequested: row.answers_requested === null ? null : Number(row.answers_requested),
    answersReturned: row.answers_returned === null ? null : Number(row.answers_returned),
    site: row.site,
    timing: row.timing,
    domains: (row.domains ?? []).map((each) => ({ domain: each.domain, finalDomain: each.final_domain })),
  };
}

// Stages --------------------------------------------------------------------------------------------

/**
 * Takes an audit's current stage for one worker: the attempt's number, or null when another worker
 * has it or the audit has moved on.
 */
export async function claimAuditStage(
  db: Db,
  audit: { readonly id: string; readonly state: AuditState },
  now: Date,
): Promise<number | null> {
  const [row] = await db<{ stage_attempts: number }[]>`
    update public.audits set stage_claimed_at = ${iso(now)}, stage_attempts = stage_attempts + 1
    where id = ${audit.id} and state = ${audit.state}
      and (stage_claimed_at is null or stage_claimed_at <= ${iso(new Date(now.getTime() - AUDIT_STAGE_STALE_MS))})
    returning stage_attempts`;
  return row ? Number(row.stage_attempts) : null;
}

/** Gives back a stage that failed, so the next round takes it again. */
export async function releaseAuditStage(db: Db, audit: Pick<DueAudit, 'id' | 'state'>): Promise<void> {
  await db`update public.audits set stage_claimed_at = null where id = ${audit.id} and state = ${audit.state}`;
}

/** Adds to an audit's timing log (Gate 1): seconds from its start, by stage. */
export async function noteAuditTimes(
  db: Db,
  auditId: string,
  times: Readonly<Record<string, unknown>>,
): Promise<void> {
  await db`update public.audits set timing = timing || ${json(db, times)} where id = ${auditId}`;
}

export interface AuditDraft {
  readonly questions: readonly {
    readonly text: string;
    readonly intent: string;
    readonly branded: boolean;
  }[];
  /** `SiteRead` in `@cq/audit`. */
  readonly site: unknown;
  /** Facts from the prospect's own pages, for the wrong-fact check; nobody has confirmed them. */
  readonly facts: readonly {
    readonly field: FactField;
    readonly value: string;
    readonly url: string | null;
  }[];
  /** The names the prospect and the rivals typed at intake go by, per brand as the audit stores it. */
  readonly names: readonly {
    readonly brand: string;
    /** In the shape `private.add_setup_aliases` reads. */
    readonly aliases: readonly {
      readonly alias: string;
      readonly match_case: boolean;
      readonly context_words: readonly string[];
    }[];
  }[];
  /** Seconds from the start at which the questions and the site check were done. */
  readonly times: Readonly<Record<string, unknown>>;
}

/**
 * Ends the drafting stage: the questions become the hidden project's prompts, the names its brands'
 * aliases, the site's facts its facts sheet, and the audit goes on to collect answers, or waits for
 * its questions to be edited. False when the audit has moved on or gone.
 */
export async function saveAuditDraft(db: Db, auditId: string, draft: AuditDraft): Promise<boolean> {
  return atomic(db, async (tx) => {
    const [audit] = await tx<{ workspace_id: string; project_id: string; state: AuditState }[]>`
      select workspace_id, project_id, state from public.audits where id = ${auditId} for update`;
    if (audit?.state !== 'drafting') return false;
    if (draft.names.length > 0)
      await tx`
        select private.add_setup_aliases(b.workspace_id, b.id, n.aliases)
        from jsonb_to_recordset(${json(tx, draft.names)}) as n(brand text, aliases jsonb)
        join public.brands b
          on b.project_id = ${audit.project_id} and b.parent_brand_id is null and b.name = n.brand`;
    if (draft.facts.length > 0)
      await tx`
        insert into public.facts (workspace_id, project_id, field, value, source, source_url)
        select ${audit.workspace_id}, ${audit.project_id}, f.field::public.fact_field, f.value, 'website', f.url
        from jsonb_to_recordset(${json(tx, draft.facts)}) as f(field text, value text, url text)`;
    await tx`select private.set_audit_questions(${auditId}, ${json(tx, draft.questions)})`;
    await tx`
      update public.audits
      set state = case when started_at is null then 'review' else 'collecting' end::public.audit_state,
          site = ${json(tx, draft.site)}, timing = timing || ${json(tx, draft.times)},
          stage_claimed_at = null, stage_attempts = 0
      where id = ${auditId}`;
    return true;
  });
}

// Asking the engines --------------------------------------------------------------------------------

/**
 * Asks every question on every engine, three times each (F1-04): 240 runs for 20 questions, each
 * linked to the task of its shared unit (SP-16). A task somebody else's run created this hour is
 * joined, and one that already has its answer gives it at once. Returns how many runs the audit
 * has, or null when it is not waiting to be submitted.
 */
export async function requestAuditRuns(db: Db, auditId: string, now: Date): Promise<number | null> {
  return atomic(db, async (tx) => {
    const [audit] = await tx<
      {
        workspace_id: string;
        project_id: string;
        state: AuditState;
        submitted_at: Date | null;
        started_at: Date;
        market: Market;
        language: Language;
        questions: AuditQuestionRow[];
      }[]
    >`
      select workspace_id, project_id, state, submitted_at, started_at, market, language, questions
      from public.audits where id = ${auditId} for update`;
    if (audit?.state !== 'collecting' || audit.submitted_at !== null) return null;

    const wanted = audit.questions.flatMap((question) => {
      const asked = questionOf({ text: question.text, language: audit.language, country: audit.market });
      return ENGINES.flatMap((engine) => {
        const request: AnswerRequest = { engine, ...asked, prompt_text: promptForKey(asked.prompt_text) };
        const cache = cacheKey(request, now);
        return Array.from({ length: RUNS_PER_CHECK }, (_, index) => ({
          prompt_version_id: question.prompt_id,
          run_index: index + 1,
          cache_key: cache,
          unique_key: uniqueKey(cache, index + 1),
          ...request,
        }));
      });
    });
    const runs = tx`
      select * from jsonb_to_recordset(${json(tx, wanted)}) as w(
        prompt_version_id uuid, engine public.engine, run_index smallint, cache_key text, unique_key text,
        prompt_text text, location_code integer, language_code text, device text)`;

    await tx`
      insert into public.tasks (unique_key, engine, queue, run_index, cache_key, prompt_text, location_code,
                                language_code, device)
      select w.unique_key, w.engine, 'priority', w.run_index, w.cache_key, w.prompt_text, w.location_code,
             w.language_code, w.device
      from (${runs}) w
      where not exists (
        select 1 from public.tasks t where t.cache_key = w.cache_key and t.run_index = w.run_index
      )
      on conflict (unique_key) do nothing`;
    // An audit joins a unit still waiting on the standard queue: it cannot wait for it.
    await tx`
      update public.tasks t set queue = 'priority', not_before = null
      from (${runs}) w
      where t.cache_key = w.cache_key and t.run_index = w.run_index and t.state = 'pending'
        and t.queue = 'standard'`;
    // Each run joins its unit's latest attempt: the second one after a search engine error.
    await tx`
      insert into public.answer_links (workspace_id, project_id, prompt_version_id, audit_id, engine, run_index,
                                       cache_key, task_id)
      select ${audit.workspace_id}, ${audit.project_id}, w.prompt_version_id, ${auditId}, w.engine, w.run_index,
             w.cache_key, t.id
      from (${runs}) w
      join lateral (
        select t.id from public.tasks t
        where t.cache_key = w.cache_key and t.run_index = w.run_index
        order by t.attempt desc
        limit 1
      ) t on true
      on conflict do nothing`;
    const answered = await tx<{ answer_id: string }[]>`
      update public.answer_links l set answer_id = n.id, answered_at = ${iso(now)}
      from public.answers n
      where l.audit_id = ${auditId} and l.answer_id is null and n.task_id = l.task_id
      returning l.answer_id`;
    await splitAnswerCosts(
      tx,
      answered.map((row) => row.answer_id),
    );
    const [linked] = await tx<{ runs: number }[]>`
      select count(*)::int as runs from public.answer_links where audit_id = ${auditId}`;
    await tx`
      update public.audits
      set submitted_at = ${iso(now)},
          timing = timing || ${json(tx, { submitted: secondsFrom(audit.started_at, now) })},
          stage_claimed_at = null, stage_attempts = 0
      where id = ${auditId}`;
    return linked?.runs ?? 0;
  });
}

/** Answers that came in from a shared task at submission: their extraction is queued like any other. */
export async function answeredRuns(db: Db, auditId: string): Promise<string[]> {
  const rows = await db<{ answer_id: string }[]>`
    select distinct l.answer_id from public.answer_links l
    where l.audit_id = ${auditId} and l.answer_id is not null
      and not exists (
        select 1 from public.extractions x where x.answer_id = l.answer_id and x.project_id = l.project_id
      )`;
  return rows.map((row) => row.answer_id);
}

// The straggler rule (F1-08) ------------------------------------------------------------------------

/** A task to ask for again in Live mode. */
export interface LiveTask extends CollectTarget {
  /** It was still waiting to be posted: nothing is on its way if the Live call fails. */
  readonly unposted: boolean;
}

/**
 * Takes an audit's missing answers to ask for again in Live mode, once per audit and once per task:
 * a Live answer is paid for twice over, and another audit waiting for the same task gets this one's.
 * A task still waiting to be posted is taken off the queue. Null when the audit has had its turn.
 */
export async function claimLiveTasks(db: Db, auditId: string, now: Date): Promise<LiveTask[] | null> {
  return atomic(db, async (tx) => {
    const [audit] = await tx<{ started_at: Date }[]>`
      update public.audits set live_at = ${iso(now)}
      where id = ${auditId} and state = 'collecting' and submitted_at is not null and live_at is null
      returning started_at`;
    if (!audit) return null;
    const missing = tx`
      live_at is null and id in (
        select l.task_id from public.answer_links l where l.audit_id = ${auditId} and l.answer_id is null
      )`;
    // A task is off the queue before anything else could post it.
    const unposted = await tx<LiveTask[]>`
      update public.tasks set live_at = ${iso(now)}, claimed_at = ${iso(now)}, state = 'posting'
      where state = 'pending' and ${missing}
      returning ${tx.unsafe(COLLECT_TARGET)}, true as unposted`;
    const posted = await tx<LiveTask[]>`
      update public.tasks set live_at = ${iso(now)}
      where state <> 'collected' and ${missing}
      returning ${tx.unsafe(COLLECT_TARGET)}, false as unposted`;
    const rows = [...posted, ...unposted];
    await noteAuditTimes(tx, auditId, { live: secondsFrom(audit.started_at, now), live_asked: rows.length });
    return rows;
  });
}

/**
 * Questions that were never posted and that Live did not answer either: they go back on the queue for
 * whoever still waits for them, and end here when only closed audits asked.
 */
export async function giveBackLiveTasks(db: Db, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  await db`
    update public.tasks t
    set claimed_at = null, status_message = 'No answer in Live mode.',
        state = case when exists (
          select 1 from public.answer_links l
          left join public.audits a on a.id = l.audit_id
          where l.task_id = t.id and l.answer_id is null and (a.id is null or a.state = 'collecting')
        ) then 'pending' else 'failed' end::public.task_state
    where t.id = any(${db.array([...taskIds])}::uuid[]) and t.state = 'posting' and t.provider_task_id is null`;
}

/**
 * Adds what a Live re-request cost to its task, and to its answer when the first request's came back
 * meanwhile. Returns what the task has cost in all, and whether it already has its answer.
 */
export async function recordLiveCost(
  db: Db,
  taskId: string,
  costMicros: number,
): Promise<{ readonly costMicros: number; readonly answered: boolean }> {
  return atomic(db, async (tx) => {
    const [task] = await tx<{ cost_micros: number }[]>`
      update public.tasks set cost_micros = cost_micros + ${costMicros} where id = ${taskId}
      returning cost_micros::float8 as cost_micros`;
    const answers = await tx<{ id: string }[]>`
      update public.answers set cost_micros = cost_micros + ${costMicros} where task_id = ${taskId}
      returning id`;
    await splitAnswerCosts(
      tx,
      answers.map((row) => row.id),
    );
    return { costMicros: Number(task?.cost_micros ?? costMicros), answered: answers.length > 0 };
  });
}

// Closing -------------------------------------------------------------------------------------------

export interface ClosedAudit {
  readonly requested: number;
  readonly returned: number;
}

/**
 * Closes an audit's collection (minute 9, or sooner when everything is in): what came back is what
 * the report counts, and the timing log keeps how each engine did. An answer arriving later is
 * stored with its task, but this audit does not read it. Null when it was already closed.
 */
export async function closeAudit(db: Db, auditId: string, now: Date): Promise<ClosedAudit | null> {
  return atomic(db, async (tx) => {
    const [audit] = await tx<{ started_at: Date }[]>`
      select started_at from public.audits where id = ${auditId} and state = 'collecting' for update`;
    if (!audit) return null;
    const engines = await tx<
      {
        engine: Engine;
        requested: number;
        answered: number;
        live: number;
        median: number | null;
        last: number | null;
      }[]
    >`
      select l.engine, count(*)::int as requested, count(n.id)::int as answered,
             (count(*) filter (where t.live_at is not null))::int as live,
             extract(epoch from percentile_disc(0.5) within group (order by l.answered_at)
                                  filter (where n.id is not null)
                                - ${iso(audit.started_at)}::timestamptz)::int as median,
             extract(epoch from max(l.answered_at) filter (where n.id is not null)
                                - ${iso(audit.started_at)}::timestamptz)::int as last
      from public.answer_links l
      join public.tasks t on t.id = l.task_id
      -- A search error stored after its retry is not an answer that came back.
      left join public.answers n on n.id = l.answer_id and n.status <> 'error'
      where l.audit_id = ${auditId}
      group by l.engine
      order by l.engine`;
    const requested = engines.reduce((sum, row) => sum + row.requested, 0);
    const returned = engines.reduce((sum, row) => sum + row.answered, 0);
    const times = {
      closed: secondsFrom(audit.started_at, now),
      engines: Object.fromEntries(engines.map(({ engine, ...counts }) => [engine, counts])),
    };
    await tx`
      update public.audits
      set state = 'scoring', closed_at = ${iso(now)}, answers_requested = ${requested},
          answers_returned = ${returned}, timing = timing || ${json(tx, times)},
          stage_claimed_at = null, stage_attempts = 0
      where id = ${auditId}`;
    // A question still waiting to be posted (a pause, an hourly limit) would be paid for and read by
    // nobody, unless a client's check or another open audit waits for the same answer. This audit is
    // no longer collecting, so its own links do not count.
    await tx`
      update public.tasks t
      set state = 'failed', status_message = 'The audit closed before this was posted.'
      where t.state = 'pending'
        and t.id in (select l.task_id from public.answer_links l where l.audit_id = ${auditId})
        and not exists (
          select 1 from public.answer_links o
          left join public.audits a on a.id = o.audit_id
          where o.task_id = t.id and o.answer_id is null and (a.id is null or a.state = 'collecting')
        )`;
    return { requested, returned };
  });
}

/** Marks an audit's most-cited pages as being read, once; false when they already are. */
export async function claimAuditPages(db: Db, auditId: string, now: Date): Promise<boolean> {
  const rows = await db`
    update public.audits set pages_at = ${iso(now)}
    where id = ${auditId} and state = 'collecting' and pages_at is null
    returning id`;
  return rows.length === 1;
}

/** Whether a project's audit still reads answers: one that has closed and been scored does not. */
export async function auditReadsAnswers(db: Db, projectId: string): Promise<boolean> {
  const [row] = await db<{ state: AuditState }[]>`
    select state from public.audits where project_id = ${projectId}`;
  return row?.state === 'collecting' || row?.state === 'scoring';
}

// Scoring -------------------------------------------------------------------------------------------

/** One requested run of an audit: its answer as stored, and what the extraction kept of the model's reading. */
export interface AuditRunRow {
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly answer:
    | (AnswerForExtraction & {
        readonly modelLabel: string | null;
        readonly capturedAt: string;
      })
    | null;
  readonly extraction: { readonly status: ExtractionStatus; readonly llm: unknown } | null;
}

/**
 * Every requested run of an audit, returned or not, in the order of its questions' ids. An answer
 * that came in after the audit closed is not one of its answers (F1-08).
 */
export async function auditRuns(db: Db, auditId: string): Promise<AuditRunRow[]> {
  const rows = await db<
    {
      prompt_version_id: string;
      engine: Engine;
      run_index: number;
      answer_id: string | null;
      status: AnswerStatus | null;
      model_label: string | null;
      markdown: string | null;
      citations: AnswerForExtraction['citations'] | null;
      provider_brand_entities: { title?: unknown }[] | null;
      captured_at: Date | null;
      extraction_status: ExtractionStatus | null;
      llm: unknown;
    }[]
  >`
    select l.prompt_version_id, l.engine, l.run_index, n.id as answer_id, n.status, n.model_label, n.markdown,
           n.citations, n.provider_brand_entities, n.captured_at, x.status as extraction_status, x.llm
    from public.answer_links l
    join public.audits a on a.id = l.audit_id
    left join public.answers n
      on n.id = l.answer_id and (a.closed_at is null or l.answered_at <= a.closed_at)
    left join public.extractions x on x.answer_id = n.id and x.project_id = l.project_id
    where l.audit_id = ${auditId}
    order by l.prompt_version_id, l.engine, l.run_index`;
  return rows.map((row) => {
    const captured = row.captured_at?.toISOString() ?? null;
    return {
      promptId: row.prompt_version_id,
      engine: row.engine,
      run: Number(row.run_index),
      answer:
        row.answer_id === null || row.status === null || captured === null
          ? null
          : {
              id: row.answer_id,
              engine: row.engine,
              status: row.status,
              markdown: row.markdown ?? '',
              citations: row.citations ?? [],
              providerBrandEntities: (row.provider_brand_entities ?? []).flatMap((entity) =>
                typeof entity.title === 'string' ? [{ title: entity.title }] : [],
              ),
              capturedOn: captured.slice(0, 10),
              capturedAt: captured,
              modelLabel: row.model_label,
            },
      extraction: row.extraction_status === null ? null : { status: row.extraction_status, llm: row.llm },
    };
  });
}

/** Meters an audit's own model calls: drafting its questions, reading its facts, wording its fixes. */
export async function meterAuditCalls(
  db: Db,
  scope: { readonly workspaceId: string; readonly projectId: string },
  calls: readonly MeteredCall[],
  now: Date,
): Promise<void> {
  if (calls.length === 0) return;
  const events = calls.map((call) => ({ cost: call.costMicros, source: call.source }));
  await db`
    insert into public.usage_events (workspace_id, project_id, kind, quantity, cost_micros, currency, source,
                                     occurred_at)
    select ${scope.workspaceId}, ${scope.projectId}, 'llm_call', 1, e.cost, 'USD', e.source, ${iso(now)}
    from jsonb_to_recordset(${json(db, events)}) as e(cost bigint, source text)
    on conflict (source) do nothing`;
}

/** What decides whose branding a report carries: the plan, and what the workspace has set. */
export interface AuditBrandingInput {
  readonly whiteLabel: boolean;
  readonly workspaceName: string;
  readonly branding: {
    readonly display_name: string | null;
    readonly accent: string | null;
    readonly logo: string | null;
    readonly footer: string | null;
    readonly cta_label: string | null;
    readonly cta_url: string | null;
  } | null;
}

export async function auditBranding(db: Db, workspaceId: string): Promise<AuditBrandingInput> {
  const [row] = await db<
    { name: string; white_label: boolean | null; branding: AuditBrandingInput['branding'] }[]
  >`
    select w.name, l.white_label,
           case when b.workspace_id is null then null
             else jsonb_build_object('display_name', b.display_name, 'accent', b.accent, 'logo', b.logo,
                                     'footer', b.footer, 'cta_label', b.cta_label, 'cta_url', b.cta_url)
           end as branding
    from public.workspaces w
    left join private.plan_limits(w.id) l on true
    left join public.workspace_branding b on b.workspace_id = w.id
    where w.id = ${workspaceId}`;
  return {
    whiteLabel: row?.white_label ?? false,
    workspaceName: row?.name ?? '',
    branding: row?.branding ?? null,
  };
}

/** 32 random bytes in base64url: a link nobody can guess (F1-13; at least 128 bits). */
export const newLinkToken = (): string => randomBytes(32).toString('base64url');

export interface AuditPublication {
  /** `AuditReport` in `@cq/audit`, frozen. */
  readonly report: unknown;
  /** `ReportBranding` in `@cq/audit`, frozen with it. */
  readonly branding: unknown;
  readonly token: string;
  /** Whether there is a PDF service to print it. */
  readonly pdf: boolean;
  readonly times: Readonly<Record<string, unknown>>;
}

/**
 * Publishes an audit: its report and branding are frozen, its link works for 90 days, and what it
 * cost is summed up. False when it was published already or is gone.
 */
export async function publishAudit(
  db: Db,
  auditId: string,
  publication: AuditPublication,
  now: Date,
): Promise<boolean> {
  const rows = await db`
    update public.audits a
    set state = 'published', published_at = ${iso(now)}, report = ${json(db, publication.report)},
        branding = ${json(db, publication.branding)}, link_token = ${publication.token},
        link_hash = ${createHash('sha256').update(publication.token).digest('hex')},
        link_expires_at = ${iso(new Date(now.getTime() + AUDIT_LINK_DAYS * 24 * HOUR_MS))},
        pdf_state = ${publication.pdf ? 'pending' : 'none'},
        timing = a.timing || ${json(db, publication.times)}
                 || jsonb_build_object('published',
                      greatest(0, round(extract(epoch from ${iso(now)}::timestamptz - a.started_at)))::int),
        cost_micros = ${auditCost(db)}, stage_claimed_at = null, stage_attempts = 0
    where a.id = ${auditId} and a.state = 'scoring'
    returning a.id`;
  return rows.length === 1;
}

/** Everything spent on the audit `a`: its answers' shares, its pages and its model calls (F1-18). */
const auditCost = (db: Db) => db`(
  select coalesce(sum(u.cost_micros), 0) from public.usage_events u where u.project_id = a.project_id
)`;

/**
 * Stops an audit for a reason of `AUDIT_FAILURES` in `@cq/audit`. It does not count against the
 * plan, and what it had not asked for yet is never asked. False when it was not running.
 */
export async function failAudit(db: Db, auditId: string, failure: string, now: Date): Promise<boolean> {
  return atomic(db, async (tx) => {
    const rows = await tx`
      update public.audits a
      set state = 'failed', failed_at = ${iso(now)}, failure = ${failure}, cost_micros = ${auditCost(tx)},
          stage_claimed_at = null
      where a.id = ${auditId} and a.state in ('drafting', 'collecting', 'scoring')
      returning a.id`;
    if (rows.length === 0) return false;
    await tx`delete from public.usage_events where source = ${`audit:${auditId}`}`;

    const unposted = await tx<{ id: string }[]>`
      select t.id from public.tasks t
      where t.state = 'pending'
        and t.id in (select l.task_id from public.answer_links l where l.audit_id = ${auditId})
      order by t.id
      for update`;
    const ids = unposted.map((row) => row.id);
    if (ids.length === 0) return true;
    await tx`
      delete from public.answer_links
      where audit_id = ${auditId} and task_id = any(${tx.array(ids)}::uuid[])`;
    await tx`
      delete from public.tasks t
      where t.id = any(${tx.array(ids)}::uuid[])
        and not exists (select 1 from public.answer_links l where l.task_id = t.id)`;
    return true;
  });
}

// The PDF (F1-13, SP-28) ----------------------------------------------------------------------------

export interface AuditPdfJob {
  readonly workspaceId: string;
  readonly token: string;
  readonly attempt: number;
}

/** Takes a published audit's PDF to print; null when another worker has it. */
export async function claimAuditPdf(db: Db, auditId: string, now: Date): Promise<AuditPdfJob | null> {
  const [row] = await db<{ workspace_id: string; link_token: string; pdf_attempts: number }[]>`
    update public.audits set pdf_claimed_at = ${iso(now)}, pdf_attempts = pdf_attempts + 1
    where id = ${auditId} and state = 'published' and pdf_state = 'pending'
      and (pdf_claimed_at is null or pdf_claimed_at <= ${iso(new Date(now.getTime() - AUDIT_PDF_STALE_MS))})
    returning workspace_id, link_token, pdf_attempts`;
  return row
    ? { workspaceId: row.workspace_id, token: row.link_token, attempt: Number(row.pdf_attempts) }
    : null;
}

/**
 * Notes where a printed PDF is stored. False when the audit was deleted meanwhile: the file, which
 * the deletion could not know of, is then put down for removal.
 */
export async function saveAuditPdf(
  db: Db,
  auditId: string,
  pdf: { readonly key: string; readonly bytes: number },
  now: Date,
): Promise<boolean> {
  return atomic(db, async (tx) => {
    const rows = await tx`
      update public.audits a
      set pdf_state = 'ready', pdf_key = ${pdf.key}, pdf_bytes = ${pdf.bytes}, pdf_claimed_at = null,
          timing = a.timing || jsonb_build_object('pdf',
            greatest(0, round(extract(epoch from ${iso(now)}::timestamptz - a.started_at)))::int)
      where a.id = ${auditId} and a.state = 'published' and a.pdf_state = 'pending'
      returning a.id`;
    if (rows.length === 1) return true;
    // Another worker may have printed it first, to the same key.
    const kept = await tx`select 1 from public.audits where id = ${auditId}`;
    if (kept.length === 1) return true;
    await tx`
      insert into private.files_to_delete (key) values (${pdf.key}) on conflict (key) do nothing`;
    return false;
  });
}

/**
 * A print that failed. It is tried again once its claim has gone stale, which gives a PDF service
 * that is being replaced the time to come back; after the last attempt it is given up. The web
 * report stands either way.
 */
export async function failAuditPdf(db: Db, auditId: string, attempt: number): Promise<void> {
  if (attempt < AUDIT_PDF_ATTEMPTS) return;
  await db`
    update public.audits set pdf_state = 'failed', pdf_claimed_at = null
    where id = ${auditId} and pdf_state = 'pending'`;
}

// Files to remove (section 4.6) ---------------------------------------------------------------------

/** Keys of stored files whose audit was deleted, the ones tried least first. */
export async function filesToDelete(db: Db, limit = 100): Promise<string[]> {
  const rows = await db<{ key: string }[]>`
    select key from private.files_to_delete order by attempts, requested_at, key limit ${limit}`;
  return rows.map((row) => row.key);
}

/** Forgets the files that are gone, and counts a try for those that could not be removed. */
export async function settleDeletedFiles(
  db: Db,
  result: { readonly removed: readonly string[]; readonly failed: readonly string[] },
): Promise<void> {
  if (result.removed.length > 0)
    await db`delete from private.files_to_delete where key = any(${db.array([...result.removed])}::text[])`;
  if (result.failed.length > 0)
    await db`
      update private.files_to_delete set attempts = least(attempts + 1, 1000)
      where key = any(${db.array([...result.failed])}::text[])`;
}
