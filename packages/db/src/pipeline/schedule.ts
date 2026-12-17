import { providerLanguageCode, slotKey } from '@cq/adapters';
import {
  ENGINES,
  MARKET_LOCATION_CODES,
  RUN_SPREAD_MINUTES,
  TRACKING_DEVICE,
  answersPerCheck,
  dueHours,
  hourStart,
  isBrandedPrompt,
  isDueAt,
  runNotBefore,
  runsPerCheck,
  slotForNewQuestion,
  weeklySlotOf,
  type AliasRule,
  type Language,
  type Market,
  type PromptSchedule,
} from '@cq/core';
import { openCheck } from './checks';
import { MINUTE_MS, atomic, iso, type Db } from './db';
import { requestRuns, type RunRequest } from './runs';

/*
 * The tracking scheduler (step 08 section 4.1; F2-06, F2-07, F2-19, SP-16, SP-37). The worker's
 * `checks-due` job runs every minute and opens, from the database, the checks due in the current
 * hour and in the catch-up hours before it: each weekly prompt in its question's weekly slot, each
 * daily prompt at the fixed daily hour. A check asks every engine for its runs on the standard
 * queue, with the runs spread inside the hour; the submit job posts them, up to 100 tasks a call.
 * Paused prompts and projects, and workspaces whose plan does not track (an ended trial or pilot,
 * decision S07-04), are simply not selected, so nothing of theirs is scheduled (decision S08-01).
 * Before a check is opened its prompt is marked branded or not again by the client's names
 * (F2-03), so the check, which keeps the mark, is counted where it belongs (decision S08-03).
 */

/** A prompt the scheduler checks: the current version of an active prompt it may track. */
export interface TrackedPrompt {
  readonly prompt_version_id: string;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly text: string;
  readonly language: Language;
  readonly country: Market;
  readonly schedule: PromptSchedule;
  /** Names the client (F2-03); marked again before each check. */
  readonly is_branded: boolean;
  /** A version is never checked for an hour before it existed. */
  readonly created_at: string;
}

/** Checks opened per job run at most, so a catch-up after an outage never holds the submit queue for long. */
export const MAX_CHECKS_PER_RUN = 500;

/**
 * Every prompt the scheduler may check: current versions of active prompts, in active projects of
 * active workspaces whose plan tracks (step 07's `plan_allows_tracking`).
 */
export async function trackedPrompts(db: Db): Promise<TrackedPrompt[]> {
  const rows = await db<(Omit<TrackedPrompt, 'created_at'> & { created_at: Date | string })[]>`
    with tracking as (
      select w.id
      from public.workspaces w
      where w.status = 'active' and private.plan_allows_tracking(w.id)
    )
    select q.id as prompt_version_id, q.workspace_id, q.project_id, q.text, q.language, q.country,
           q.schedule, q.is_branded, q.created_at
    from public.prompts q
    join public.projects p on p.id = q.project_id and p.workspace_id = q.workspace_id
    join tracking t on t.id = q.workspace_id
    where q.superseded_at is null and q.status = 'active' and p.status = 'active'
    order by q.project_id, q.id`;
  return rows.map((row) => ({
    ...row,
    created_at: typeof row.created_at === 'string' ? row.created_at : row.created_at.toISOString(),
  }));
}

/** The question a prompt asks every engine: its text, its country, the language code per D13, desktop. */
export function questionOf(prompt: Pick<TrackedPrompt, 'text' | 'language' | 'country'>) {
  return {
    prompt_text: prompt.text,
    location_code: MARKET_LOCATION_CODES[prompt.country],
    language_code: providerLanguageCode(prompt.language),
    device: TRACKING_DEVICE,
  } as const;
}

const keyOf = (prompt: TrackedPrompt): string => slotKey(questionOf(prompt));

/**
 * The weekly slot of each weekly prompt, by prompt version (F2-07). A question tracked anywhere
 * keeps the slot it was first given in `schedule_slots`; a new question takes its project's slot,
 * or the daily hour on that weekday when a daily prompt asks it too. When two projects bring the
 * same new question at once, the one with the smaller project id gives the slot.
 */
export async function weeklySlots(db: Db, prompts: readonly TrackedPrompt[]): Promise<Map<string, number>> {
  const weekly = prompts.filter((prompt) => prompt.schedule === 'weekly');
  const keys = new Map(weekly.map((prompt) => [prompt.prompt_version_id, keyOf(prompt)] as const));
  const distinctKeys = [...new Set(keys.values())];
  if (distinctKeys.length === 0) return new Map();

  const known = await slotsOf(db, distinctKeys);
  const askedDaily = new Set(prompts.filter((prompt) => prompt.schedule === 'daily').map(keyOf));
  const fresh = new Map<string, number>();
  for (const prompt of [...weekly].sort((a, b) => a.project_id.localeCompare(b.project_id))) {
    const key = keys.get(prompt.prompt_version_id);
    if (key === undefined || known.has(key) || fresh.has(key)) continue;
    fresh.set(key, slotForNewQuestion(weeklySlotOf(prompt.project_id), askedDaily.has(key)));
  }
  if (fresh.size > 0) {
    const rows = [...fresh].map(([slot_key, hour_of_week]) => ({ slot_key, hour_of_week }));
    await db`insert into public.schedule_slots ${db(rows, 'slot_key', 'hour_of_week')} on conflict (slot_key) do nothing`;
    // Another scheduler may have given a slot a moment earlier: the stored one stands.
    for (const [key, hour] of await slotsOf(db, [...fresh.keys()])) known.set(key, hour);
  }

  const slots = new Map<string, number>();
  for (const [promptVersionId, key] of keys) {
    const hour = known.get(key);
    if (hour !== undefined) slots.set(promptVersionId, hour);
  }
  return slots;
}

async function slotsOf(db: Db, keys: readonly string[]): Promise<Map<string, number>> {
  const rows = await db<{ slot_key: string; hour_of_week: number }[]>`
    select slot_key, hour_of_week from public.schedule_slots where slot_key = any(${db.array([...keys])}::text[])`;
  return new Map(rows.map((row) => [row.slot_key, row.hour_of_week]));
}

/**
 * The client's names per project, which make a prompt branded (F2-03): the client brand's name and
 * its aliases, with each alias's case rule, as the web app reads them. A project without a client
 * brand is left out.
 */
export async function clientAliasRules(
  db: Db,
  projectIds: readonly string[],
): Promise<Map<string, AliasRule[]>> {
  if (projectIds.length === 0) return new Map();
  const rows = await db<{ project_id: string; alias: string; match_case: boolean | null }[]>`
    select b.project_id, b.name as alias, null::boolean as match_case
    from public.brands b
    where b.role = 'client' and b.project_id = any(${db.array([...projectIds])}::uuid[])
    union all
    select b.project_id, a.alias, a.match_case
    from public.brand_aliases a
    join public.brands b on b.id = a.brand_id
    where b.role = 'client' and b.project_id = any(${db.array([...projectIds])}::uuid[])`;
  const rules = new Map<string, AliasRule[]>();
  for (const row of rows) {
    const list = rules.get(row.project_id) ?? [];
    list.push(
      row.match_case === null ? { alias: row.alias } : { alias: row.alias, matchCase: row.match_case },
    );
    rules.set(row.project_id, list);
  }
  return rules;
}

/**
 * Marks these prompts branded or not by their client's names, where the mark is out of date (an
 * alias added or removed since); returns how many changed. The database logs each change.
 */
export async function remarkPrompts(db: Db, prompts: readonly TrackedPrompt[]): Promise<number> {
  const unique = [...new Map(prompts.map((prompt) => [prompt.prompt_version_id, prompt])).values()];
  const rules = await clientAliasRules(db, [...new Set(unique.map((prompt) => prompt.project_id))]);
  let changed = 0;
  for (const prompt of unique) {
    const names = rules.get(prompt.project_id);
    if (!names) continue;
    const branded = isBrandedPrompt(prompt.text, names);
    if (branded === prompt.is_branded) continue;
    const updated = await db`
      update public.prompts set is_branded = ${branded}
      where id = ${prompt.prompt_version_id} and superseded_at is null and is_branded <> ${branded}`;
    changed += updated.count;
  }
  return changed;
}

/** One check to open: a prompt and the hour it is scheduled for. */
export interface DueCheck {
  readonly prompt: TrackedPrompt;
  readonly hour: Date;
}

/** The checks due in these hours, oldest hour first, never for an hour before the prompt version existed. */
export function dueChecks(
  prompts: readonly TrackedPrompt[],
  slots: ReadonlyMap<string, number>,
  hours: readonly Date[],
): DueCheck[] {
  const due: DueCheck[] = [];
  for (const hour of hours) {
    for (const prompt of prompts) {
      if (hour.getTime() < hourStart(new Date(prompt.created_at)).getTime()) continue;
      const slot = prompt.schedule === 'weekly' ? slots.get(prompt.prompt_version_id) : 0;
      if (slot === undefined) continue;
      if (isDueAt(prompt.schedule, slot, hour)) due.push({ prompt, hour });
    }
  }
  return due;
}

/**
 * A check's run requests: every engine, each run on the standard queue, keyed to the slot's hour
 * so identical questions share their tasks (SP-16). The runs are posted 20 minutes apart from the
 * slot's start, or from now when a check is opened late, so one project's runs never go together.
 */
export function checkRuns(check: DueCheck, checkId: string, now: Date): RunRequest[] {
  const { prompt, hour } = check;
  const question = questionOf(prompt);
  const runs: RunRequest[] = [];
  for (const engine of ENGINES) {
    for (let runIndex = 1; runIndex <= runsPerCheck(prompt.schedule); runIndex += 1) {
      const late = now.getTime() + (runIndex - 1) * RUN_SPREAD_MINUTES * MINUTE_MS;
      runs.push({
        workspaceId: prompt.workspace_id,
        projectId: prompt.project_id,
        promptVersionId: prompt.prompt_version_id,
        checkId,
        runIndex,
        queue: 'standard',
        request: { engine, ...question },
        at: hour,
        notBefore: new Date(Math.max(runNotBefore(hour, runIndex).getTime(), late)),
      });
    }
  }
  return runs;
}

export interface ScheduleSummary {
  /** Prompts the scheduler may check. */
  readonly tracked: number;
  /** Checks due in the hours looked at, opened before or now. */
  readonly due: number;
  readonly opened: number;
  /** Run requests made for the checks opened now. */
  readonly runs: number;
  /** Prompts marked branded or not again before their checks were opened (F2-03). */
  readonly remarked: number;
  /** Due checks left for the next run by the per-run cap. */
  readonly deferred: number;
}

/** Opens every check due now or in the catch-up hours that is not open yet (F2-06). */
export async function openDueChecks(
  db: Db,
  now: Date,
  limit: number = MAX_CHECKS_PER_RUN,
): Promise<ScheduleSummary> {
  const prompts = await trackedPrompts(db);
  const slots = await weeklySlots(db, prompts);
  const hours = dueHours(now);
  const due = dueChecks(prompts, slots, hours);
  if (due.length === 0)
    return { tracked: prompts.length, due: 0, opened: 0, runs: 0, remarked: 0, deferred: 0 };

  const ids = [...new Set(due.map((check) => check.prompt.prompt_version_id))];
  const existing = await db<{ prompt_version_id: string; scheduled_for: Date | string }[]>`
    select prompt_version_id, scheduled_for from public.checks
    where scheduled_for >= ${iso(hours[0] ?? now)} and prompt_version_id = any(${db.array(ids)}::uuid[])`;
  const opened = new Set(
    existing.map((row) => `${row.prompt_version_id}|${new Date(row.scheduled_for).toISOString()}`),
  );
  const missing = due.filter(
    (check) => !opened.has(`${check.prompt.prompt_version_id}|${check.hour.toISOString()}`),
  );
  const toOpen = missing.slice(0, limit);
  const remarked = await remarkPrompts(
    db,
    toOpen.map((check) => check.prompt),
  );

  let runs = 0;
  const used = new Set<string>();
  for (const check of toOpen) {
    // Each check in its own transaction: one that fails leaves the others opened, and the next
    // minute's run tries it again.
    await atomic(db, async (tx) => {
      const checkId = await openCheck(tx, {
        workspaceId: check.prompt.workspace_id,
        projectId: check.prompt.project_id,
        promptVersionId: check.prompt.prompt_version_id,
        scheduledFor: check.hour,
        runsExpected: answersPerCheck(check.prompt.schedule),
      });
      const requests = checkRuns(check, checkId, now);
      await requestRuns(tx, requests, now);
      runs += requests.length;
    });
    if (check.prompt.schedule === 'weekly') used.add(keyOf(check.prompt));
  }
  if (used.size > 0)
    await db`update public.schedule_slots set last_used_at = ${iso(now)} where slot_key = any(${db.array([...used])}::text[])`;

  return {
    tracked: prompts.length,
    due: due.length,
    opened: toOpen.length,
    runs,
    remarked,
    deferred: missing.length - toOpen.length,
  };
}
