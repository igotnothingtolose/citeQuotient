import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  PRICE_MICROS,
  adapterFor,
  microsFromDollars,
  rawObjectKey,
  type AnswerRequest,
  type DfsTask,
  type RawStore,
} from '@cq/adapters';
import { DEVICES, ENGINES, RUNS_PER_CHECK, type Device, type Engine } from '@cq/core';
import { atomic, findTask, iso, openCheck, requestRuns, storeAnswer, type Db } from '@cq/db/pipeline';
import { NO_MODELS, extractAnswer } from '@cq/worker/extract';
import { PEOPLE } from './data';
import { REAL_DATA_WORKSPACE_NAME } from './real-data';

/*
 * `pnpm import:fixtures` (step 04 section 4.11): stored DataForSEO answers go through the same
 * adapters and the same pipeline steps as a collected task (the runs of a check, the raw file
 * first, then the common answer record, its links, usage and cost), and are linked to step 03's
 * three real-data demo projects. Nothing is sent to DataForSEO: the answers are read from a run
 * folder, laid out as `run_test.py` writes one (tasks.json and raw/<prompt>_<engine>_r<run>.json),
 * such as the stored fixtures or a week of step 02's 4-week repeat.
 */

/**
 * A run folder's answer file, run 1 to 3 of a prompt on an engine: the stored fixtures ask prompts
 * A01 to C10, the 4-week repeat D01 to G10 as well.
 */
export const RUN_FILE = /^([A-Za-z0-9]+)_(chatgpt|gemini|ai_overview|ai_mode)_r([1-3])\.json$/;

/** One answer of a run folder: its task-log entry and the raw file it names. */
export interface FolderAnswer {
  readonly file: string;
  readonly promptId: string;
  readonly engine: Engine;
  readonly run: number;
  readonly providerTaskId: string;
  readonly postedAt: Date;
  readonly fetchedAt: Date;
  /** What the post cost, from the task log; the standard list price when the log gives none. */
  readonly costMicros: number;
  /** As the task was asked: its prompt text, location, language and device. */
  readonly request: AnswerRequest;
  /** The raw file's text, stored as it is. */
  readonly raw: string;
  readonly task: DfsTask;
}

export interface RunFolder {
  readonly dir: string;
  readonly answers: readonly FolderAnswer[];
  /**
   * Runs in the task log without a raw file, such as tasks refused when posted or never returned:
   * not imported, so their checks stay open until the worker closes them as partial (F2-20).
   */
  readonly unanswered: readonly string[];
}

interface TaskLogEntry {
  readonly task_id?: unknown;
  readonly status?: unknown;
  readonly prompt_id?: unknown;
  readonly surface?: unknown;
  readonly run?: unknown;
  readonly cost?: unknown;
  readonly posted_at?: unknown;
  readonly fetched_at?: unknown;
  readonly file?: unknown;
}

/** `run_test.py`'s timestamps, "2026-12-04 17:53:52 UTC", or an ISO time. */
export function parseLogTime(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const text = value.trim().replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/, '$1T$2Z');
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

function requestOf(engine: Engine, task: DfsTask, file: string): AnswerRequest {
  const data = task.data ?? {};
  const { keyword, location_code: location, language_code: language } = data;
  const device = data.device ?? 'desktop';
  if (typeof keyword !== 'string' || keyword.trim() === '') {
    throw new Error(`${file}: the task has no keyword`);
  }
  if (typeof location !== 'number' || !Number.isInteger(location)) {
    throw new Error(`${file}: the task has no location code`);
  }
  if (typeof language !== 'string' || language === '') {
    throw new Error(`${file}: the task has no language code`);
  }
  if (typeof device !== 'string' || !DEVICES.includes(device as Device)) {
    throw new Error(`${file}: the task has no known device`);
  }
  return {
    engine,
    prompt_text: keyword,
    location_code: location,
    language_code: language,
    device: device as Device,
  };
}

/**
 * Reads a run folder and checks that its task log and its raw files agree: every raw file must be
 * in the log, with the same DataForSEO task id, so every one of them is imported and referenced.
 */
export function readRunFolder(dir: string): RunFolder {
  const log = JSON.parse(readFileSync(path.join(dir, 'tasks.json'), 'utf8')) as unknown;
  if (!Array.isArray(log)) throw new Error(`${dir}/tasks.json is not a list of tasks`);
  const entries = new Map<string, TaskLogEntry>();
  for (const entry of log as TaskLogEntry[]) {
    if (typeof entry.file === 'string' && entry.file !== '') entries.set(entry.file, entry);
  }
  const rawDir = path.join(dir, 'raw');
  const files = readdirSync(rawDir)
    .filter((file) => file.endsWith('.json'))
    .sort();
  const withFile = new Set(files);
  const answers: FolderAnswer[] = [];
  for (const file of files) {
    const match = RUN_FILE.exec(file);
    if (!match) throw new Error(`raw/${file} is not named <prompt>_<engine>_r<run>.json`);
    const entry = entries.get(file);
    if (!entry) throw new Error(`raw/${file} is not in tasks.json`);
    const engine = match[2] as Engine;
    const raw = readFileSync(path.join(rawDir, file), 'utf8');
    const task = JSON.parse(raw) as DfsTask;
    if (typeof task.id !== 'string' || task.id !== entry.task_id) {
      throw new Error(
        `raw/${file} holds task ${String(task.id)}, but tasks.json says ${String(entry.task_id)}`,
      );
    }
    const postedAt = parseLogTime(entry.posted_at);
    if (!postedAt) throw new Error(`tasks.json gives no posting time for ${file}`);
    // The cost DataForSEO charged when the task was posted (S04-02); the list price, as the
    // collect job takes it, when the log gives none.
    const loggedCost = microsFromDollars(entry.cost);
    answers.push({
      file,
      promptId: match[1]!,
      engine,
      run: Number(match[3]),
      providerTaskId: task.id,
      postedAt,
      fetchedAt: parseLogTime(entry.fetched_at) ?? postedAt,
      costMicros: loggedCost > 0 ? loggedCost : PRICE_MICROS.standard[engine],
      request: requestOf(engine, task, file),
      raw,
      task,
    });
  }
  const unanswered = (log as TaskLogEntry[])
    .filter((entry) => typeof entry.file !== 'string' || !withFile.has(entry.file))
    .map(
      (entry) =>
        `${String(entry.prompt_id)} ${String(entry.surface)} r${String(entry.run)} (${String(entry.status)})`,
    )
    .sort();
  return { dir, answers, unanswered };
}

/** A current prompt of a real-data demo project. */
export interface DemoPrompt {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly promptVersionId: string;
  readonly text: string;
}

/** Which workspace holds the demo projects: step 03's real-data workspace, owned by Priya. */
export interface DemoWorkspace {
  readonly name: string;
  readonly ownerEmail: string;
}

export const REAL_DATA_DEMO: DemoWorkspace = {
  name: REAL_DATA_WORKSPACE_NAME,
  ownerEmail: PEOPLE.priya.email,
};

/** The demo projects' current prompts by their text. */
export async function demoPrompts(
  db: Db,
  workspace: DemoWorkspace = REAL_DATA_DEMO,
): Promise<Map<string, DemoPrompt[]>> {
  const rows = await db<DemoPrompt[]>`
    select p.workspace_id as "workspaceId", p.project_id as "projectId", p.id as "promptVersionId", p.text
    from public.prompts p
    join public.workspaces w on w.id = p.workspace_id
    join public.members m on m.workspace_id = w.id and m.role = 'owner'
    join auth.users u on u.id = m.user_id
    where w.name = ${workspace.name} and lower(u.email) = ${workspace.ownerEmail.toLowerCase()}
      and p.superseded_at is null
    order by p.created_at, p.id`;
  const byText = new Map<string, DemoPrompt[]>();
  for (const row of rows) {
    const list = byText.get(row.text.trim()) ?? [];
    list.push(row);
    byText.set(row.text.trim(), list);
  }
  return byText;
}

export interface ImportSummary {
  /** Answers stored by this import. */
  readonly stored: number;
  /** Runs whose answer was already stored, by an earlier import: linked, nothing stored twice. */
  readonly alreadyStored: number;
  /** Checks opened or found, one per demo prompt and capture. */
  readonly checks: number;
  /** Answers of this folder now in the database, per engine. */
  readonly perEngine: Readonly<Record<Engine, number>>;
  /** Prompts of the folder that no demo project asks, such as the repeat's US and UK prompts. */
  readonly skippedPrompts: readonly string[];
}

/**
 * Takes a task the import just asked for, still pending inside the import's transaction, as
 * DataForSEO posted it: with its id, posting time and cost. No worker ever sees it pending.
 */
async function markPostedAsLogged(tx: Db, taskId: string, answer: FolderAnswer): Promise<void> {
  await tx`
    update public.tasks
    set state = 'posted', provider_task_id = ${answer.providerTaskId}, claimed_at = ${iso(answer.postedAt)},
        posted_at = ${iso(answer.postedAt)}, status_code = 20100, status_message = 'Task Created.',
        cost_micros = ${answer.costMicros}
    where id = ${taskId} and state = 'pending' and provider_task_id is null`;
}

const rawKey = (answer: FolderAnswer) => rawObjectKey(answer.engine, answer.providerTaskId, answer.postedAt);

/** Stores one answer as the collect job does: raw file first, then the record, links and usage. */
async function storeAsCollected(tx: Db, taskId: string, answer: FolderAnswer, raw: RawStore): Promise<void> {
  await markPostedAsLogged(tx, taskId, answer);
  const found = await findTask(tx, {
    provider: 'dataforseo',
    providerTaskId: answer.providerTaskId,
    ourTaskId: null,
  });
  if (found.found !== 'ours' || found.task.id !== taskId) {
    throw new Error(`${answer.file}: DataForSEO task ${answer.providerTaskId} belongs to another task`);
  }
  const key = rawKey(answer);
  await raw.put(key, answer.raw);
  await storeAnswer(tx, {
    task: found.task,
    parsed: adapterFor('dataforseo', answer.engine).parse(answer.task),
    rawObjectKey: key,
    rawBytes: Buffer.byteLength(answer.raw, 'utf8'),
    costMicros: answer.costMicros,
    now: answer.fetchedAt,
  });
}

/**
 * Imports a run folder's answers into the demo projects that ask the same prompt text: one check
 * per prompt and capture, with every run on every engine, in one transaction per prompt. Importing
 * the same folder again stores nothing twice.
 */
export async function importAnswers(
  db: Db,
  answers: readonly FolderAnswer[],
  prompts: ReadonlyMap<string, readonly DemoPrompt[]>,
  raw: RawStore,
): Promise<ImportSummary> {
  const byPrompt = new Map<string, FolderAnswer[]>();
  for (const answer of answers) {
    const list = byPrompt.get(answer.promptId) ?? [];
    list.push(answer);
    byPrompt.set(answer.promptId, list);
  }
  let stored = 0;
  let alreadyStored = 0;
  let checks = 0;
  const skippedPrompts: string[] = [];
  for (const [promptId, group] of [...byPrompt].sort(([a], [b]) => a.localeCompare(b))) {
    const texts = new Set(group.map((answer) => answer.request.prompt_text.trim()));
    if (texts.size !== 1) throw new Error(`${promptId}: its answers were asked with different prompt texts`);
    const targets = prompts.get([...texts][0]!) ?? [];
    if (targets.length === 0) {
      skippedPrompts.push(promptId);
      continue;
    }
    const first = new Date(Math.min(...group.map((answer) => answer.postedAt.getTime())));
    await atomic(db, async (tx) => {
      for (const target of targets) {
        const checkId = await openCheck(tx, {
          workspaceId: target.workspaceId,
          projectId: target.projectId,
          promptVersionId: target.promptVersionId,
          scheduledFor: first,
          runsExpected: ENGINES.length * RUNS_PER_CHECK,
        });
        // Posted when the capture was: a check still missing runs is closed as partial by the
        // worker's next sweep, as a live one would be 24 hours after posting (F2-20).
        await tx`update public.checks set posted_at = ${iso(first)} where id = ${checkId} and posted_at > ${iso(first)}`;
        checks += 1;
        const linked = await requestRuns(
          tx,
          group.map((answer) => ({
            workspaceId: target.workspaceId,
            projectId: target.projectId,
            promptVersionId: target.promptVersionId,
            checkId,
            runIndex: answer.run,
            queue: 'standard' as const,
            request: answer.request,
            at: answer.postedAt,
          })),
          first,
        );
        for (const [index, link] of linked.entries()) {
          const answer = group[index]!;
          if (link.answerId === null) {
            await storeAsCollected(tx, link.taskId, answer, raw);
            stored += 1;
            continue;
          }
          // Stored by an earlier import: its raw file is written again, in case .data/raw was cleared.
          const [own] = await tx<{ id: string }[]>`
            select id from public.tasks
            where id = ${link.taskId} and provider = 'dataforseo' and provider_task_id = ${answer.providerTaskId}`;
          if (own) await raw.put(rawKey(answer), answer.raw);
          alreadyStored += 1;
        }
      }
    });
  }
  return {
    stored,
    alreadyStored,
    checks,
    perEngine: await answersPerEngine(db, answers),
    skippedPrompts,
  };
}

/** The folder's answers now in the database, by engine: found by their DataForSEO task ids. */
async function answersPerEngine(db: Db, answers: readonly FolderAnswer[]): Promise<Record<Engine, number>> {
  const counts = Object.fromEntries(ENGINES.map((engine) => [engine, 0])) as Record<Engine, number>;
  if (answers.length === 0) return counts;
  const rows = await db<{ engine: Engine; answers: number }[]>`
    select a.engine, count(*)::int as answers
    from public.answers a
    join public.tasks t on t.id = a.task_id
    where t.provider = 'dataforseo'
      and t.provider_task_id = any(${db.array(answers.map((answer) => answer.providerTaskId))}::text[])
    group by a.engine`;
  for (const row of rows) counts[row.engine] = row.answers;
  return counts;
}

export interface ExtractionSummary {
  /** Answer and project pairs extracted now; pairs extracted before are left as they are. */
  readonly extracted: number;
  readonly byStatus: Readonly<Record<string, number>>;
}

/**
 * Extracts the imported answers for the demo projects (step 05), as the local worker would, but
 * without a model: the alias stage, citation classes and source flags, each answer labelled "LLM
 * unavailable" (or skipped by the skip rule). No LLM and no DataForSEO call is made, so no cost is
 * recorded. A project's later list edits recompute these extractions in the local worker (F3-14).
 */
export async function extractImported(
  db: Db,
  projectIds: readonly string[],
  now: () => Date = () => new Date(),
): Promise<ExtractionSummary> {
  if (projectIds.length === 0) return { extracted: 0, byStatus: {} };
  const pairs = await db<{ answer_id: string; project_id: string; workspace_id: string }[]>`
    select distinct l.answer_id, l.project_id, l.workspace_id
    from public.answer_links l join public.answers a on a.id = l.answer_id
    where l.project_id = any(${db.array([...projectIds])}::uuid[]) and a.status = 'ok'
      and not exists (select 1 from public.extractions e
                      where e.answer_id = l.answer_id and e.project_id = l.project_id)
    order by l.project_id, l.answer_id`;
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const byStatus: Record<string, number> = {};
  let extracted = 0;
  for (const pair of pairs) {
    const result = await extractAnswer(
      { db, models: NO_MODELS, now, log: quiet },
      { answerId: pair.answer_id, projectId: pair.project_id, workspaceId: pair.workspace_id },
    );
    if (result.outcome !== 'extracted') continue;
    extracted += 1;
    byStatus[result.status] = (byStatus[result.status] ?? 0) + 1;
  }
  return { extracted, byStatus };
}
