import { randomUUID } from 'node:crypto';
import type { ParsedAnswer } from '@cq/adapters';
import { ENGINES, type Engine } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AUDIT_PDF_ATTEMPTS,
  AUDIT_PDF_STALE_MS,
  AUDIT_STAGE_STALE_MS,
  answeredRuns,
  auditBranding,
  auditDetails,
  auditReadsAnswers,
  auditRuns,
  claimAuditPages,
  claimAuditPdf,
  claimAuditStage,
  claimLiveTasks,
  claimTasks,
  closeAudit,
  dueAudits,
  failAudit,
  failAuditPdf,
  failTasks,
  filesToDelete,
  findTask,
  markPosted,
  meterAuditCalls,
  newLinkToken,
  noteAuditTimes,
  openCheck,
  publishAudit,
  questionOf,
  recordLiveCost,
  releaseAuditStage,
  requestAuditRuns,
  requestRuns,
  retryAfterSearchError,
  saveAuditDraft,
  saveAuditPdf,
  settleDeletedFiles,
  storeAnswer,
  type AuditDraft,
  type CollectTarget,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  checkedDomain,
  createUser,
  createWorkspace,
  fillAudit,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 10's audits in the database: who may start, run, read, share and delete one (sections 4.1, 4.5,
// 4.6 and 4.9), and the worker's statements that take it from stage to stage. Every test runs in a
// transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

type Json = Parameters<Tx['json']>[0];

interface Started {
  readonly audit_id: string;
  readonly reused: boolean;
}

const later = (from: Date, minutes: number) => new Date(from.getTime() + minutes * 60_000);

/** A workspace whose Owner confirmed their address, on an address domain of its own. */
async function agency(tx: Tx, plan: string | null = 'growth', type: 'agency' | 'brand' = 'agency') {
  const owner = await createUser(tx, 'priya', {
    confirmed: true,
    domain: `${randomUUID().slice(0, 8)}.test`,
  });
  const ws = await createWorkspace(tx, owner, type, 'Northlight Digital', plan);
  return { owner, ws };
}

async function addMember(tx: Tx, workspaceId: string, role: 'admin' | 'member'): Promise<TestUser> {
  const user = await createUser(tx, role, { confirmed: true });
  await tx`insert into public.members (workspace_id, user_id, role) values (${workspaceId}, ${user.id}, ${role})`;
  return user;
}

const intake = (requests: readonly string[], extra: Record<string, unknown> = {}) => ({
  domains: requests.map((request_id) => ({ request_id })),
  brand_name: 'Corvana CRM',
  category: 'CRM software for small businesses',
  market: 'IN',
  language: 'en',
  rivals: ['PipeLoop', 'Stackly'],
  ...extra,
});

/** create_audit as the person calls it through the Data API. */
const create = (tx: Tx, user: TestUser, workspaceId: string, body: unknown): Promise<Started> =>
  asUser(
    tx,
    user,
    (as) => as<{ result: Started }[]>`
      select public.create_audit(${workspaceId}, ${as.json(body as Json)}) as result`,
  ).then(([row]) => row!.result);

const run = (tx: Tx, user: TestUser, auditId: string, questions: unknown): Promise<Started> =>
  asUser(
    tx,
    user,
    (as) => as<{ result: Started }[]>`
      select public.run_audit(${auditId}, ${as.json(questions as Json)}) as result`,
  ).then(([row]) => row!.result);

const progress = (tx: Tx, user: TestUser, auditId: string) =>
  asUser(
    tx,
    user,
    (as) => as<{ progress: Record<string, unknown> | null }[]>`
      select public.audit_progress(${auditId}) as progress`,
  ).then(([row]) => row!.progress);

const auditsUsed = (tx: Tx, user: TestUser, workspaceId: string) =>
  asUser(
    tx,
    user,
    (as) => as<{ audits_used: number; projects_used: number; prompts_used: number }[]>`
      select audits_used, projects_used, prompts_used from public.plan_usage(${workspaceId})`,
  ).then(([row]) => row!);

/** Questions no other test file asks, so no two tests wait for the same task. The last names the brand. */
const questionList = (count = 15) =>
  Array.from({ length: count }, (_, index) =>
    index === count - 1
      ? { text: 'audit test: is corvana crm any good', intent: 'brand', branded: true }
      : { text: `audit test: best crm for team ${index + 1}`, intent: 'discovery', branded: false },
  );

const draft = (overrides: Partial<AuditDraft> = {}): AuditDraft => ({
  questions: questionList(),
  site: { llmsTxt: 'absent' },
  facts: [{ field: 'price', value: 'Starter plan ₹799/month', url: 'https://corvana.com/pricing' }],
  names: [
    { brand: 'Corvana CRM', aliases: [{ alias: 'Corvana', match_case: false, context_words: [] }] },
    { brand: 'Stackly', aliases: [{ alias: 'Stackly', match_case: true, context_words: ['crm'] }] },
    { brand: 'Nobody here', aliases: [{ alias: 'Nobody', match_case: false, context_words: [] }] },
  ],
  times: { drafted: 14, site: 9 },
  ...overrides,
});

/** An audit asked for in one go and drafted, so it is waiting to ask the engines. */
async function drafted(tx: Tx, plan = 'growth') {
  const { owner, ws } = await agency(tx, plan);
  const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
  const { audit_id: auditId } = await create(tx, owner, ws.id, intake([request]));
  expect(await saveAuditDraft(tx, auditId, draft())).toBe(true);
  const [row] = await tx<{ project_id: string; started_at: Date }[]>`
    select project_id, started_at from public.audits where id = ${auditId}`;
  return { owner, ws, auditId, projectId: row!.project_id, startedAt: row!.started_at };
}

/** The audit as the worker's tick reads it. */
const due = async (tx: Tx, auditId: string) =>
  (await dueAudits(tx, 1000)).find((audit) => audit.id === auditId);

/** Posts everything the audit waits for, as the submit worker does. */
async function post(tx: Tx, auditId: string, now: Date, engines: readonly Engine[] = ENGINES): Promise<void> {
  const own = new Set(
    (
      await tx<{ task_id: string }[]>`select task_id from public.answer_links where audit_id = ${auditId}`
    ).map((row) => row.task_id),
  );
  for (const engine of engines) {
    const claimed = await claimTasks(tx, { engine, queue: 'priority', limit: 1000, now });
    await markPosted(
      tx,
      claimed
        .filter((task) => own.has(task.id))
        .map((task) => ({
          taskId: task.id,
          providerTaskId: randomUUID(),
          statusCode: 20100,
          statusMessage: 'Task Created.',
          costMicros: 2400,
        })),
      now,
    );
  }
}

/** How many of an audit's tasks the submit worker would still claim. */
async function claimable(tx: Tx, auditId: string, engine: Engine, now: Date): Promise<number> {
  const claimed = await claimTasks(tx, { engine, queue: 'priority', limit: 1000, now });
  const own = await tx`
    select distinct task_id from public.answer_links
    where audit_id = ${auditId} and task_id = any(${tx.array(claimed.map((task) => task.id))}::uuid[])`;
  return own.length;
}

/** One engine's posted tasks of an audit, in the order of its questions and runs. */
async function postedTasks(tx: Tx, auditId: string, engine: Engine): Promise<CollectTarget[]> {
  const rows = await tx<{ provider_task_id: string }[]>`
    select t.provider_task_id from public.tasks t
    join public.answer_links l on l.task_id = t.id
    join public.prompts p on p.id = l.prompt_version_id
    where l.audit_id = ${auditId} and t.engine = ${engine} and t.provider_task_id is not null
    order by p.text, l.run_index`;
  const tasks: CollectTarget[] = [];
  for (const row of rows) {
    const found = await findTask(tx, {
      provider: 'dataforseo',
      providerTaskId: row.provider_task_id,
      ourTaskId: null,
    });
    if (found.found === 'ours') tasks.push(found.task);
  }
  return tasks;
}

const answer = (task: CollectTarget, now: Date, overrides: Partial<ParsedAnswer> = {}): ParsedAnswer => ({
  provider: 'dataforseo',
  engine: task.engine,
  model_label: task.engine === 'chatgpt' ? 'gpt-6' : null,
  location_code: 2356,
  language_code: 'en',
  device: 'desktop',
  captured_at: now.toISOString(),
  prompt_text: task.prompt_text,
  status: 'ok',
  status_code: 20000,
  status_message: 'Ok.',
  markdown: 'PipeLoop leads, with Corvana close behind.',
  citations: [
    { url: 'https://pipeloop.com/', domain: 'pipeloop.com', title: 'PipeLoop', kind: 'website', position: 1 },
  ],
  fanout_queries: [],
  provider_brand_entities: [],
  local_businesses: [],
  searched_domains: [],
  check_url: null,
  ...overrides,
});

const store = (
  tx: Tx,
  task: CollectTarget,
  now: Date,
  overrides: Partial<ParsedAnswer> = {},
  liveTaskId?: string,
) =>
  storeAnswer(tx, {
    task,
    parsed: answer(task, now, overrides),
    rawObjectKey: `raw/dataforseo/${task.engine}/audit-test/${liveTaskId ?? task.provider_task_id}.json`,
    rawBytes: 2048,
    costMicros: task.cost_micros,
    ...(liveTaskId === undefined ? {} : { liveTaskId }),
    now,
  });

/** An audit with a few ChatGPT answers in, closed and waiting for its report. */
async function scored(tx: Tx) {
  const audit = await drafted(tx);
  const now = later(audit.startedAt, 1);
  await requestAuditRuns(tx, audit.auditId, now);
  await post(tx, audit.auditId, now);
  const tasks = (await postedTasks(tx, audit.auditId, 'chatgpt')).slice(0, 3);
  const answerIds: string[] = [];
  for (const task of tasks) answerIds.push((await store(tx, task, later(now, 2))).answerId);
  expect(await closeAudit(tx, audit.auditId, later(audit.startedAt, 9))).toEqual({
    requested: 180,
    returned: 3,
  });
  return { ...audit, answerIds };
}

const publication = (token: string, pdf = true) => ({
  report: { version: 1, headline: 'ChatGPT never recommends Corvana' },
  branding: { owner: 'agency', name: 'Northlight Digital' },
  token,
  pdf,
  times: { scored: 540 },
});

const shared = (tx: Tx, token: string) =>
  asAnon(
    tx,
    (as) => as<{ shared: Record<string, unknown> | null }[]>`select public.shared_audit(${token}) as shared`,
  ).then(([row]) => row!.shared);

describe('asking for an audit (section 4.1, F1-01, F1-03)', () => {
  it('gives it a hidden project of its own and counts it, without a place of a client’s or a prompt', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com', { finalHost: 'www.corvana.com' });
      const second = await checkedDomain(tx, owner, ws.id, 'corvana.in', { status: 'bot_protected' });
      const created = await create(
        tx,
        owner,
        ws.id,
        intake([request, second], { rivals: ['PipeLoop', ' pipeloop ', 'corvana  crm', 'Stackly', ''] }),
      );
      expect(created.reused).toBe(false);

      const [audit] = await tx`
        select a.domain, a.brand_name, a.category, a.market, a.language, a.rivals, a.question_count, a.state,
               a.started_at is not null as started, a.created_by, p.kind, p.status, p.brand_name as project_name
        from public.audits a join public.projects p on p.id = a.project_id
        where a.id = ${created.audit_id}`;
      expect(audit).toEqual({
        domain: 'corvana.com',
        brand_name: 'Corvana CRM',
        category: 'CRM software for small businesses',
        market: 'IN',
        language: 'en',
        rivals: ['PipeLoop', 'Stackly'],
        question_count: 20,
        state: 'drafting',
        started: true,
        created_by: owner.id,
        kind: 'audit',
        status: 'archived',
        project_name: 'Corvana CRM',
      });
      const brands = await tx<{ name: string; role: string }[]>`
        select b.name, b.role from public.brands b join public.audits a on a.project_id = b.project_id
        where a.id = ${created.audit_id} order by b.name`;
      expect(brands).toEqual([
        { name: 'Corvana CRM', role: 'client' },
        { name: 'PipeLoop', role: 'rival' },
        { name: 'Stackly', role: 'rival' },
      ]);
      const details = await auditDetails(tx, created.audit_id);
      expect(details).toMatchObject({
        id: created.audit_id,
        workspaceId: ws.id,
        createdBy: owner.id,
        rivals: ['PipeLoop', 'Stackly'],
        questionCount: 20,
        questions: [],
        state: 'drafting',
        site: null,
        domains: [
          { domain: 'corvana.com', finalDomain: 'www.corvana.com' },
          { domain: 'corvana.in', finalDomain: 'corvana.in' },
        ],
      });
      expect(await auditDetails(tx, randomUUID())).toBeNull();

      const [event] = await tx`
        select quantity, project_id, kind from public.usage_events where source = ${`audit:${created.audit_id}`}`;
      expect(event).toEqual({ quantity: 1, project_id: null, kind: 'audit' });
      expect(await auditsUsed(tx, owner, ws.id)).toEqual({
        audits_used: 1,
        projects_used: 0,
        prompts_used: 0,
      });

      // Every member reads it; nobody outside does, and what it costs us is nobody's to read.
      const member = await addMember(tx, ws.id, 'member');
      const seen = await asUser(tx, member, (as) => as`select id, state from public.audits`);
      expect(seen).toEqual([{ id: created.audit_id, state: 'drafting' }]);
      const outsider = await createUser(tx, 'tom');
      expect(await asUser(tx, outsider, (as) => as`select id from public.audits`)).toHaveLength(0);
      expect(await progress(tx, outsider, created.audit_id)).toBeNull();
      await expect(asUser(tx, member, (as) => as`select cost_micros from public.audits`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('shows the earlier results for the same domain and settings within 24 hours, whoever asks (4.6)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const member = await addMember(tx, ws.id, 'member');
      const first = await create(
        tx,
        owner,
        ws.id,
        intake([await checkedDomain(tx, owner, ws.id, 'corvana.com')]),
      );
      const again = await checkedDomain(tx, member, ws.id, 'www.corvana.com');
      expect(
        await create(
          tx,
          member,
          ws.id,
          intake([again], { brand_name: 'corvana crm', rivals: ['stackly', 'PipeLoop'] }),
        ),
      ).toEqual({ audit_id: first.audit_id, reused: true });
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 1 });

      // Anything that changes the questions or the answers is a new audit.
      const hindi = await create(tx, owner, ws.id, intake([again], { language: 'hi' }));
      expect(hindi.reused).toBe(false);
      const rivals = await create(tx, owner, ws.id, intake([again], { rivals: ['PipeLoop'] }));
      expect(rivals.reused).toBe(false);
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 3 });

      // A failed audit is not results, and after a day the answers may have changed.
      await failAudit(tx, hindi.audit_id, 'answers', new Date());
      expect((await create(tx, owner, ws.id, intake([again], { language: 'hi' }))).reused).toBe(false);
      await tx`update public.audits set started_at = now() - interval '25 hours' where id = ${first.audit_id}`;
      expect((await create(tx, owner, ws.id, intake([again]))).reused).toBe(false);

      // Another workspace's audit of the same brand stays its own.
      const other = await agency(tx);
      const theirs = await checkedDomain(tx, other.owner, other.ws.id, 'corvana.com');
      expect((await create(tx, other.owner, other.ws.id, intake([theirs]))).reused).toBe(false);
    });
  });

  it('refuses what the setup would not accept, saying why', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const ask = (body: unknown, user = owner, workspaceId = ws.id) =>
        refusal(create(tx, user, workspaceId, body));

      const broken: unknown[] = [
        [],
        {},
        intake([]),
        intake(Array.from({ length: 6 }, () => request)),
        intake([request], { brand_name: '  ' }),
        intake([request], { category: '' }),
        intake([request], { category: 'x'.repeat(121) }),
        intake([request], { market: 'DE' }),
        intake([request], { language: 'fr' }),
        intake([request], { questions: 14 }),
        intake([request], { questions: 26 }),
        intake([request], { rivals: ['a', 'b', 'c', 'd', 'e', 'f'] }),
        intake([request], { rivals: 'PipeLoop' }),
        intake([request], { run_at_once: 'yes' }),
      ];
      for (const body of broken)
        expect(await ask(body), JSON.stringify(body)).toMatchObject({ hint: 'audit_invalid' });

      // Only a domain the worker checked and accepted, for this workspace (section 4.9).
      const parked = await checkedDomain(tx, owner, ws.id, 'halvora.com', {
        status: 'parked',
        verdict: 'blocked',
      });
      const other = await agency(tx);
      const theirs = await checkedDomain(tx, other.owner, other.ws.id, 'stackly.com');
      for (const unchecked of [randomUUID(), parked, theirs])
        expect(await ask(intake([unchecked]))).toMatchObject({ hint: 'setup_unchecked' });

      expect(await ask(intake([request]), other.owner)).toMatchObject({ hint: 'not_member' });
      await expect(
        asAnon(tx, (as) => as`select public.create_audit(${ws.id}, ${as.json(intake([request]) as Json)})`),
      ).rejects.toThrow(/permission denied/);

      const unverified = await createUser(tx, 'unverified');
      const theirWs = await createWorkspace(tx, unverified, 'agency', 'Unverified Agency');
      const own = await checkedDomain(tx, unverified, theirWs.id, 'corvana.com');
      expect(await ask(intake([own]), unverified, theirWs.id)).toMatchObject({ hint: 'email_not_verified' });
      const planless = await agency(tx, null);
      const fresh = await checkedDomain(tx, planless.owner, planless.ws.id, 'corvana.com');
      expect(await ask(intake([fresh]), planless.owner, planless.ws.id)).toMatchObject({ hint: 'no_plan' });
    });
  });

  it('refuses a fourth audit in a Free plan’s month, and the trial’s second (F8-01, FD-10)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const free = await agency(tx, 'free', 'brand');
      for (const domain of ['a.example', 'b.example', 'c.example']) {
        const request = await checkedDomain(tx, free.owner, free.ws.id, domain);
        expect((await create(tx, free.owner, free.ws.id, intake([request]))).reused).toBe(false);
      }
      const fourth = await checkedDomain(tx, free.owner, free.ws.id, 'd.example');
      const refused = await refusal(create(tx, free.owner, free.ws.id, intake([fourth])));
      expect(refused).toMatchObject({
        hint: 'limit_audits',
        message: 'Audit limit reached on Free',
        detail: { limit: 3, used: 3, plan: 'Free' },
      });
      expect(Date.parse(String(refused.detail?.period_end))).toBeGreaterThan(Date.now());
      const [kept] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.projects where workspace_id = ${free.ws.id}`;
      expect(kept!.n).toBe(3);

      const trial = await agency(tx, null);
      await asUser(tx, trial.owner, (as) => as`select public.choose_plan(${trial.ws.id}, 'trial')`);
      const one = await checkedDomain(tx, trial.owner, trial.ws.id, 'e.example');
      expect((await create(tx, trial.owner, trial.ws.id, intake([one]))).reused).toBe(false);
      const two = await checkedDomain(tx, trial.owner, trial.ws.id, 'f.example');
      expect(await refusal(create(tx, trial.owner, trial.ws.id, intake([two])))).toMatchObject({
        hint: 'limit_audits',
        detail: { limit: 1, used: 1 },
      });
    });
  });

  it('waits while collection is paused or the workspace is being deleted (sections 4.7 and 4.9)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const first = await create(tx, owner, ws.id, intake([request]));
      await tx`insert into public.ops_flags (key, value) values ('submissions_paused', '{"code": 40210}')
               on conflict (key) do nothing`;
      // Today's results are there all the same.
      expect(await create(tx, owner, ws.id, intake([request]))).toEqual({
        audit_id: first.audit_id,
        reused: true,
      });
      const next = await checkedDomain(tx, owner, ws.id, 'halvora.com');
      expect(await refusal(create(tx, owner, ws.id, intake([next])))).toMatchObject({
        hint: 'audits_paused',
      });

      await tx`delete from public.ops_flags where key = 'submissions_paused'`;
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${ws.id})`);
      expect(await refusal(create(tx, owner, ws.id, intake([next])))).toMatchObject({
        hint: 'workspace_closing',
      });
    });
  });
});

describe('editing the questions first (F1-02)', () => {
  it('drafts without counting, waits for its questions, and counts when it runs', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const first = await create(tx, owner, ws.id, intake([request], { run_at_once: false }));
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 0 });
      // Coming back to the form opens the same draft.
      expect(await create(tx, owner, ws.id, intake([request], { run_at_once: false }))).toEqual({
        audit_id: first.audit_id,
        reused: true,
      });
      expect(await refusal(run(tx, owner, first.audit_id, questionList()))).toMatchObject({
        hint: 'audit_state',
      });

      expect(await saveAuditDraft(tx, first.audit_id, draft())).toBe(true);
      expect(await progress(tx, owner, first.audit_id)).toMatchObject({
        state: 'review',
        questions: 15,
        drafted: true,
        started_at: null,
        engines: [],
      });

      const edited = [
        ...questionList(16).slice(0, 14),
        { text: '  audit test:   cheapest crm  in india ', intent: 'price', branded: false },
        questionList(16)[15]!,
      ];
      expect(await run(tx, owner, first.audit_id, edited)).toEqual({
        audit_id: first.audit_id,
        reused: false,
      });
      expect(await auditsUsed(tx, owner, ws.id)).toEqual({
        audits_used: 1,
        projects_used: 0,
        prompts_used: 0,
      });
      const details = await auditDetails(tx, first.audit_id);
      expect(details).toMatchObject({ state: 'collecting', questionCount: 16 });
      expect(details?.startedAt).toBeInstanceOf(Date);
      expect(details?.questions[14]).toMatchObject({
        text: 'audit test: cheapest crm in india',
        intent: 'price',
      });
      const prompts = await tx<{ id: string; status: string; is_branded: boolean }[]>`
        select id, status, is_branded from public.prompts where project_id = ${details!.projectId}`;
      expect(prompts.map((prompt) => prompt.id).sort()).toEqual(
        details!.questions.map((question) => question.prompt_id).sort(),
      );
      expect(new Set(prompts.map((prompt) => prompt.status))).toEqual(new Set(['paused']));
      expect(prompts.filter((prompt) => prompt.is_branded)).toHaveLength(1);

      // The button pressed twice, or by two people, runs it once.
      expect(await run(tx, owner, first.audit_id, edited)).toEqual({
        audit_id: first.audit_id,
        reused: false,
      });
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 1 });
    });
  });

  it('starts from today’s earlier questions, and the same questions show the earlier results', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws, auditId } = await drafted(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const second = await create(tx, owner, ws.id, intake([request], { run_at_once: false }));
      expect(second.reused).toBe(false);
      const taken = await auditDetails(tx, second.audit_id);
      expect(taken?.questions).toEqual(questionList());
      await saveAuditDraft(tx, second.audit_id, draft({ questions: questionList() }));

      const shuffled = [...questionList()].reverse().map((question) => ({
        ...question,
        text: question.text.toUpperCase(),
      }));
      expect(await run(tx, owner, second.audit_id, shuffled)).toEqual({ audit_id: auditId, reused: true });
      expect(await auditDetails(tx, second.audit_id)).toBeNull();
      const [hidden] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.projects where id = ${taken!.projectId}`;
      expect(hidden!.n).toBe(0);
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 1 });
    });
  });

  it('runs 15 to 25 different questions, at least one of them without the prospect’s name', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const { audit_id } = await create(tx, owner, ws.id, intake([request], { run_at_once: false }));
      await saveAuditDraft(tx, audit_id, draft());
      const good = questionList();
      const broken: unknown[] = [
        good.slice(0, 14),
        questionList(26),
        [...good.slice(0, 14), { text: 'AUDIT TEST:  best crm for team 1', intent: 'price', branded: false }],
        good.map((question) => ({ ...question, branded: true })),
        [...good.slice(0, 14), { text: ' ', intent: 'price', branded: false }],
        [...good.slice(0, 14), { text: 'x'.repeat(501), intent: 'price', branded: false }],
        [...good.slice(0, 14), { text: 'cheapest crm', intent: 'navigation', branded: false }],
        [...good.slice(0, 14), { text: 'cheapest crm', intent: 'price', branded: 'no' }],
        [...good.slice(0, 14), 'cheapest crm'],
        { text: 'cheapest crm' },
      ];
      for (const questions of broken)
        expect(await refusal(run(tx, owner, audit_id, questions)), JSON.stringify(questions)).toMatchObject({
          hint: 'audit_questions',
        });
      const outsider = await createUser(tx, 'tom', { confirmed: true });
      expect(await refusal(run(tx, outsider, audit_id, good))).toMatchObject({ hint: 'audit_not_found' });
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 0 });
    });
  });

  it('meets the plan’s limit and a pause when it runs, not only when it was drafted', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx, 'starter');
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const { audit_id } = await create(tx, owner, ws.id, intake([request], { run_at_once: false }));
      await saveAuditDraft(tx, audit_id, draft());
      await tx`
        insert into public.usage_events (workspace_id, kind, quantity, source)
        select ${ws.id}::uuid, 'audit', 1, 'audit:' || gen_random_uuid() from generate_series(1, 10)`;
      expect(await refusal(run(tx, owner, audit_id, questionList()))).toMatchObject({
        hint: 'limit_audits',
        detail: { limit: 10, used: 10, plan: 'Agency Starter' },
      });
      await tx`delete from public.usage_events where workspace_id = ${ws.id}`;
      await tx`insert into public.ops_flags (key, value) values ('submissions_paused', '{"code": 40200}')
               on conflict (key) do nothing`;
      expect(await refusal(run(tx, owner, audit_id, questionList()))).toMatchObject({
        hint: 'audits_paused',
      });
      await tx`delete from public.ops_flags where key = 'submissions_paused'`;
      expect((await run(tx, owner, audit_id, questionList())).reused).toBe(false);
    });
  });

  it('keeps at most ten unrun drafts a day for one workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      for (let i = 1; i <= 10; i += 1)
        await create(tx, owner, ws.id, intake([request], { run_at_once: false, category: `category ${i}` }));
      expect(
        await refusal(
          create(tx, owner, ws.id, intake([request], { run_at_once: false, category: 'one more' })),
        ),
      ).toMatchObject({ hint: 'audit_drafts', detail: { limit: 10 } });
      expect((await create(tx, owner, ws.id, intake([request]))).reused).toBe(false);
    });
  });
});

describe('the worker’s stages (sections 4.1 and 4.6)', () => {
  it('gives a stage to one worker at a time, and again when one died with it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
      const { audit_id: id } = await create(tx, owner, ws.id, intake([request]));
      const now = new Date();
      expect(await due(tx, id)).toMatchObject({ state: 'drafting', stageAttempts: 0, requested: 0 });
      expect(await claimAuditStage(tx, { id, state: 'drafting' }, now)).toBe(1);
      expect(await claimAuditStage(tx, { id, state: 'drafting' }, now)).toBeNull();
      expect(await claimAuditStage(tx, { id, state: 'collecting' }, now)).toBeNull();
      const stale = new Date(now.getTime() + AUDIT_STAGE_STALE_MS + 1000);
      expect(await claimAuditStage(tx, { id, state: 'drafting' }, stale)).toBe(2);
      await releaseAuditStage(tx, { id, state: 'drafting' });
      expect(await claimAuditStage(tx, { id, state: 'drafting' }, stale)).toBe(3);
      await noteAuditTimes(tx, id, { site: 11 });
      expect((await auditDetails(tx, id))?.timing).toEqual({ site: 11 });
    });
  });

  it('saves the draft once: questions as paused prompts, names and facts for the reading', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { auditId, projectId } = await drafted(tx);
      expect(await saveAuditDraft(tx, auditId, draft())).toBe(false);
      expect(await due(tx, auditId)).toMatchObject({
        state: 'collecting',
        stageAttempts: 0,
        stageClaimedAt: null,
      });
      // Each brand gets its own names, the rivals typed at intake too.
      const aliases = await tx`
        select b.name, b.role, a.alias, a.match_case, a.context_words
        from public.brand_aliases a join public.brands b on b.id = a.brand_id
        where b.project_id = ${projectId} and a.alias in ('Corvana', 'Stackly', 'Nobody') order by b.name`;
      expect(aliases).toEqual([
        { name: 'Corvana CRM', role: 'client', alias: 'Corvana', match_case: false, context_words: [] },
        { name: 'Stackly', role: 'rival', alias: 'Stackly', match_case: true, context_words: ['crm'] },
      ]);
      const facts = await tx`
        select field, value, source, source_url, confirmed_at from public.facts where project_id = ${projectId}`;
      expect(facts).toEqual([
        {
          field: 'price',
          value: 'Starter plan ₹799/month',
          source: 'website',
          source_url: 'https://corvana.com/pricing',
          confirmed_at: null,
        },
      ]);
    });
  });

  it('asks every question on four engines three times, at once and on the priority queue (F1-04)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, auditId, startedAt } = await drafted(tx);
      const now = later(startedAt, 1);
      expect(await requestAuditRuns(tx, auditId, now)).toBe(180);
      expect(await requestAuditRuns(tx, auditId, now)).toBeNull();
      const tasks = await tx<{ engine: Engine; queue: string; state: string; n: number }[]>`
        select t.engine, t.queue, t.state, count(*)::int as n
        from public.tasks t join public.answer_links l on l.task_id = t.id
        where l.audit_id = ${auditId} group by 1, 2, 3 order by 1`;
      expect(tasks).toEqual(
        ENGINES.map((engine) => ({ engine, queue: 'priority', state: 'pending', n: 45 })),
      );
      const [unit] = await tx`
        select t.prompt_text, t.location_code, t.language_code, t.device, t.attempt
        from public.tasks t join public.answer_links l on l.task_id = t.id
        where l.audit_id = ${auditId} order by t.prompt_text limit 1`;
      expect(unit).toEqual({
        prompt_text: 'audit test: best crm for team 1',
        location_code: 2356,
        language_code: 'en',
        device: 'desktop',
        attempt: 1,
      });
      expect(await due(tx, auditId)).toMatchObject({ requested: 180, answered: 0, failed: 0, extracted: 0 });
      expect((await progress(tx, owner, auditId))?.engines).toEqual(
        ENGINES.map((engine) => ({
          engine,
          requested: 45,
          answered: 0,
          failed: 0,
          no_overview: 0,
          live: 0,
          extracted: 0,
        })),
      );
      expect((await auditDetails(tx, auditId))?.timing).toEqual({ drafted: 14, site: 9, submitted: 60 });
    });
  });

  it('joins what a client’s check asked this hour, waiting or answered, and shares its cost (SP-16)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { auditId, projectId, startedAt } = await drafted(tx);
      const now = later(startedAt, 1);
      const bob = await createUser(tx, 'bob');
      const theirs = await createWorkspace(tx, bob, 'agency', 'Another Agency');
      const rows = await fillWorkspace(tx, bob, theirs.id, { invite: false });
      const checkId = await openCheck(tx, {
        workspaceId: theirs.id,
        projectId: rows.projectId,
        promptVersionId: rows.promptId,
        scheduledFor: now,
        runsExpected: 2,
      });
      const asked = questionOf({ text: 'audit test: best crm for team 1', language: 'en', country: 'IN' });
      const [answered, waiting] = await requestRuns(
        tx,
        ([1, 2] as const).map((runIndex) => ({
          workspaceId: theirs.id,
          projectId: rows.projectId,
          promptVersionId: rows.promptId,
          checkId,
          runIndex,
          queue: 'standard' as const,
          request: { engine: 'chatgpt' as const, ...asked },
          at: now,
        })),
        now,
      );
      await tx`
        update public.tasks set state = 'posted', provider_task_id = ${randomUUID()}, posted_at = now(), cost_micros = 1200
        where id = ${answered!.taskId}`;
      const [task] = await tx<{ provider_task_id: string }[]>`
        select provider_task_id from public.tasks where id = ${answered!.taskId}`;
      const found = await findTask(tx, {
        provider: 'dataforseo',
        providerTaskId: task!.provider_task_id,
        ourTaskId: null,
      });
      if (found.found !== 'ours') throw new Error('task not found');
      const stored = await store(tx, found.task, now);

      expect(await requestAuditRuns(tx, auditId, now)).toBe(180);
      const [joined] = await tx`select queue, not_before from public.tasks where id = ${waiting!.taskId}`;
      expect(joined).toEqual({ queue: 'priority', not_before: null });
      expect(await answeredRuns(tx, auditId)).toEqual([stored.answerId]);
      expect(await due(tx, auditId)).toMatchObject({ requested: 180, answered: 1 });
      const shares = await tx<{ project_id: string; cost: number }[]>`
        select project_id, cost_micros::int as cost from public.usage_events where answer_id = ${stored.answerId}`;
      expect(shares.map((share) => share.cost)).toEqual([600, 600]);
      expect(new Set(shares.map((share) => share.project_id))).toEqual(new Set([rows.projectId, projectId]));
    });
  });

  it('asks again in Live mode for what is missing, once per audit and once per task (F1-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, auditId, startedAt } = await drafted(tx);
      const now = later(startedAt, 1);
      await requestAuditRuns(tx, auditId, now);
      await post(tx, auditId, now, ['chatgpt', 'gemini', 'ai_mode']);
      const chatgpt = await postedTasks(tx, auditId, 'chatgpt');
      expect(chatgpt).toHaveLength(45);
      for (const task of chatgpt.slice(0, 2)) await store(tx, task, later(now, 1));

      const at = later(startedAt, 6);
      const missing = await claimLiveTasks(tx, auditId, at);
      expect(missing).toHaveLength(178);
      expect(missing!.map((task) => task.id)).not.toContain(chatgpt[0]!.id);
      // The 45 AI Overviews were never posted: nothing of theirs is on its way.
      expect(new Set(missing!.filter((task) => task.unposted).map((task) => task.engine))).toEqual(
        new Set(['ai_overview']),
      );
      expect(missing!.filter((task) => task.unposted)).toHaveLength(45);
      expect(await claimLiveTasks(tx, auditId, at)).toBeNull();
      // One that was still waiting to be posted is off the queue.
      expect(await claimable(tx, auditId, 'ai_overview', at)).toBe(0);
      const [counts] = await tx<{ live: number; posting: number }[]>`
        select (count(*) filter (where t.live_at is not null))::int as live,
               (count(*) filter (where t.state = 'posting'))::int as posting
        from public.tasks t join public.answer_links l on l.task_id = t.id where l.audit_id = ${auditId}`;
      expect(counts).toEqual({ live: 178, posting: 45 });
      expect(await auditDetails(tx, auditId)).toMatchObject({ timing: { live: 360, live_asked: 178 } });

      // Both requests are paid for, whichever answer arrives first.
      const [third, fourth] = chatgpt.slice(2, 4) as [CollectTarget, CollectTarget];
      expect(await recordLiveCost(tx, third.id, 4000)).toEqual({ costMicros: 6400, answered: false });
      const live = await store(tx, third, later(startedAt, 7), {}, 'live-of-the-third');
      const first = await store(tx, fourth, later(startedAt, 7));
      expect(await recordLiveCost(tx, fourth.id, 4000)).toEqual({ costMicros: 6400, answered: true });
      // The first answer stands: a Live one that comes second changes nothing.
      expect((await store(tx, fourth, later(startedAt, 8), {}, 'live-of-the-fourth')).created).toBe(false);
      const ids = await tx<{ id: string; provider_task_id: string }[]>`
        select id, provider_task_id from public.tasks where id in (${third.id}, ${fourth.id})`;
      expect(Object.fromEntries(ids.map((row) => [row.id, row.provider_task_id]))).toEqual({
        [third.id]: 'live-of-the-third',
        [fourth.id]: fourth.provider_task_id,
      });
      // The request the Live answer overtook is recognised by its tag and not collected.
      expect(
        await findTask(tx, {
          provider: 'dataforseo',
          providerTaskId: third.provider_task_id!,
          ourTaskId: third.id,
        }),
      ).toMatchObject({ found: 'duplicate' });
      const costs = await tx<{ answer: number; used: number }[]>`
        select n.cost_micros::int as answer, u.cost_micros::int as used
        from public.answers n join public.usage_events u on u.answer_id = n.id
        where n.id in (${live.answerId}, ${first.answerId})`;
      expect(costs).toEqual([
        { answer: 6400, used: 6400 },
        { answer: 6400, used: 6400 },
      ]);
      const engines = (await progress(tx, owner, auditId))?.engines as { engine: string; live: number }[];
      expect(engines.find((row) => row.engine === 'chatgpt')).toMatchObject({ answered: 4, live: 43 });
    });
  });

  it('closes with what came back, counts every engine’s times, and reads no later answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws, auditId, projectId, startedAt } = await drafted(tx);
      const now = later(startedAt, 1);
      await requestAuditRuns(tx, auditId, now);
      await post(tx, auditId, now);
      const chatgpt = await postedTasks(tx, auditId, 'chatgpt');
      const first = await store(tx, chatgpt[0]!, later(startedAt, 2));
      await store(tx, chatgpt[1]!, later(startedAt, 3));
      await store(tx, chatgpt[2]!, later(startedAt, 5), { status: 'no_answer', markdown: '', citations: [] });
      const [overview] = await postedTasks(tx, auditId, 'ai_overview');
      await store(tx, overview!, later(startedAt, 2), {
        status: 'no_ai_overview',
        markdown: '',
        citations: [],
      });
      const [gemini, searchError] = await postedTasks(tx, auditId, 'gemini');
      await failTasks(tx, [gemini!.id], { code: 40102, message: 'No results' }, later(startedAt, 2));
      // A search error stored after its one retry is settled, but it is not an answer that came back.
      await store(tx, searchError!, later(startedAt, 4), {
        status: 'error',
        status_code: 40101,
        markdown: '',
        citations: [],
      });
      await tx`
        insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, no_sources,
                                        cited_not_named, named_not_cited, llm, facts_hash)
        values (${ws.id}, ${projectId}, ${first.answerId}, '05.1', 'complete', false, false, false,
                ${tx.json({ output: { brands: [] } })}, 'abc')`;
      // A change to an audit's brands asks for no recompute, as a client's would: its report is frozen.
      await tx`
        insert into public.brand_aliases (workspace_id, brand_id, alias, script)
        select workspace_id, id, 'Corvana Suite', 'latin' from public.brands
        where project_id = ${projectId} and role = 'client'`;
      const [recomputes] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.extraction_recomputes where project_id = ${projectId}`;
      expect(recomputes!.n).toBe(0);
      // Read, or with nothing to read: one extraction and the two answers that said nothing.
      expect(await due(tx, auditId)).toMatchObject({ requested: 180, answered: 4, failed: 2, extracted: 3 });

      expect(await claimAuditPages(tx, auditId, later(startedAt, 6))).toBe(true);
      expect(await claimAuditPages(tx, auditId, later(startedAt, 6))).toBe(false);
      expect(await auditReadsAnswers(tx, projectId)).toBe(true);

      expect(await closeAudit(tx, auditId, later(startedAt, 9))).toEqual({ requested: 180, returned: 4 });
      expect(await closeAudit(tx, auditId, later(startedAt, 9))).toBeNull();
      expect(await claimLiveTasks(tx, auditId, later(startedAt, 9))).toBeNull();
      expect(await auditDetails(tx, auditId)).toMatchObject({
        state: 'scoring',
        answersRequested: 180,
        answersReturned: 4,
        timing: {
          closed: 540,
          engines: {
            chatgpt: { requested: 45, answered: 3, live: 0, median: 180, last: 300 },
            gemini: { requested: 45, answered: 0, live: 0, median: null, last: null },
            ai_overview: { requested: 45, answered: 1, live: 0, median: 120, last: 120 },
            ai_mode: { requested: 45, answered: 0, live: 0, median: null, last: null },
          },
        },
      });

      const runs = await auditRuns(tx, auditId);
      expect(runs).toHaveLength(180);
      const read = runs.find((row) => row.answer?.id === first.answerId);
      expect(read).toMatchObject({
        engine: 'chatgpt',
        run: 1,
        answer: { status: 'ok', modelLabel: 'gpt-6', markdown: 'PipeLoop leads, with Corvana close behind.' },
        extraction: { status: 'complete', llm: { output: { brands: [] } } },
      });
      expect(runs.filter((row) => row.answer === null)).toHaveLength(175);
      expect(runs.filter((row) => row.answer?.status === 'error')).toHaveLength(1);
      expect(runs.filter((row) => row.extraction !== null)).toHaveLength(1);

      // One that comes in after that is kept with its task, but is not one of this audit's answers.
      const late = await store(tx, chatgpt[3]!, later(startedAt, 10));
      expect(late.answered).toHaveLength(1);
      expect((await auditRuns(tx, auditId)).filter((row) => row.answer === null)).toHaveLength(175);
    });
  });

  it('posts nothing for an audit that has closed, unless another run waits for the same answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { auditId, startedAt } = await drafted(tx);
      const other = await drafted(tx);
      const now = later(startedAt, 1);
      await requestAuditRuns(tx, auditId, now);
      await requestAuditRuns(tx, other.auditId, now);
      const waiting = async () => {
        const [row] = await tx<{ n: number }[]>`
          select count(*)::int as n from public.tasks t join public.answer_links l on l.task_id = t.id
          where l.audit_id = ${auditId} and t.state = 'pending'`;
        return row!.n;
      };
      // Both audits ask the same questions, so they wait for the same tasks.
      expect(await waiting()).toBe(180);
      await closeAudit(tx, auditId, later(startedAt, 9));
      expect(await waiting()).toBe(180);
      await closeAudit(tx, other.auditId, later(startedAt, 9));
      expect(await waiting()).toBe(0);
      expect(await due(tx, other.auditId)).toMatchObject({ requested: 180, answered: 0, failed: 180 });
    });
  });

  it('gives a failed audit back to the plan and asks nothing more (section 4.9)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws, auditId, startedAt } = await drafted(tx);
      const now = later(startedAt, 1);
      await requestAuditRuns(tx, auditId, now);
      await post(tx, auditId, now, ['chatgpt']);
      const [task] = await postedTasks(tx, auditId, 'chatgpt');
      await store(tx, task!, now);
      await meterAuditCalls(
        tx,
        { workspaceId: ws.id, projectId: (await auditDetails(tx, auditId))!.projectId },
        [{ costMicros: 3100, source: `audit-test:${auditId}` }],
        now,
      );
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 1 });

      expect(await failAudit(tx, auditId, 'answers', later(startedAt, 9))).toBe(true);
      expect(await failAudit(tx, auditId, 'answers', later(startedAt, 9))).toBe(false);
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 0 });
      const [failed] = await tx`
        select state, failure, cost_micros::int as cost from public.audits where id = ${auditId}`;
      // ChatGPT's 45 requests were charged when they were posted, though one answered; and a model call.
      expect(failed).toEqual({ state: 'failed', failure: 'answers', cost: 45 * 2400 + 3100 });
      // What was posted may still answer; what was not is gone.
      const left = await tx<{ engine: Engine; n: number }[]>`
        select engine, count(*)::int as n from public.answer_links where audit_id = ${auditId} group by engine`;
      expect(left).toEqual([{ engine: 'chatgpt', n: 45 }]);
      expect(await claimable(tx, auditId, 'gemini', now)).toBe(0);
      expect(await auditReadsAnswers(tx, (await auditDetails(tx, auditId))!.projectId)).toBe(false);
      expect(await due(tx, auditId)).toBeUndefined();
    });
  });
});

describe('what an audit cost (F1-18, section 4.8)', () => {
  it('counts every request it was charged for, its share of those others wait for, and its model calls', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws, auditId, projectId, startedAt } = await drafted(tx);
      const other = await drafted(tx);
      const now = later(startedAt, 1);
      const cost = async (id: string) => {
        const [row] = await tx<{ cost: number }[]>`select private.audit_cost(${id})::int as cost`;
        return row!.cost;
      };
      // Both ask the same questions in the same hour, so each pays half of ChatGPT's 45 requests.
      await requestAuditRuns(tx, auditId, now);
      await requestAuditRuns(tx, other.auditId, now);
      expect(await cost(auditId)).toBe(0);
      await post(tx, auditId, now, ['chatgpt']);
      expect(await cost(auditId)).toBe(45 * 1200);

      // An answer adds nothing: it was paid for when it was asked for.
      const [answered, again] = await postedTasks(tx, auditId, 'chatgpt');
      await store(tx, answered!, now);
      expect(await cost(auditId)).toBe(45 * 1200);

      // After a search error the question is asked again, and both requests were charged.
      await retryAfterSearchError(tx, again!, { code: 40101, message: 'Search Engine Error.' }, now);
      expect(await cost(auditId)).toBe(45 * 1200);
      await post(tx, auditId, now, ['chatgpt']);
      expect(await cost(auditId)).toBe(46 * 1200);

      await meterAuditCalls(
        tx,
        { workspaceId: ws.id, projectId },
        [{ costMicros: 3100, source: `audit-test:${auditId}` }],
        now,
      );
      expect(await cost(auditId)).toBe(46 * 1200 + 3100);
      expect(await cost(other.auditId)).toBe(46 * 1200);
    });
  });
});

describe('the report and its link (F1-13, F1-17)', () => {
  it('publishes once, and opens for anyone with the link and for nobody without it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws, auditId, startedAt } = await scored(tx);
      const token = newLinkToken();
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await shared(tx, token)).toBeNull();
      const at = new Date();
      expect(await publishAudit(tx, auditId, publication(token), at)).toBe(true);
      expect(await publishAudit(tx, auditId, publication(newLinkToken()), at)).toBe(false);

      const opened = await shared(tx, token);
      expect(opened).toEqual({
        state: 'live',
        report: publication(token).report,
        branding: publication(token).branding,
        published_at: expect.any(String) as string,
        expires_at: expect.any(String) as string,
        pdf: 'pending',
      });
      const days =
        (Date.parse(String(opened?.expires_at)) - Date.parse(String(opened?.published_at))) / 86_400_000;
      expect(days).toBeCloseTo(90, 3);
      for (const wrong of ['', 'x', newLinkToken(), `${token}=`, token.slice(1)])
        expect(await shared(tx, wrong)).toBeNull();

      const [row] = await tx`
        select cost_micros::int as cost, timing->'scored' as scored, (timing->>'published')::int >= 0 as timed
        from public.audits where id = ${auditId}`;
      // All 180 requests were charged, though three answered.
      expect(row).toEqual({ cost: 180 * 2400, scored: 540, timed: true });
      expect(await progress(tx, owner, auditId)).toMatchObject({ state: 'published', pdf_state: 'pending' });
      expect(startedAt.getTime()).toBeLessThanOrEqual(at.getTime());

      // Deleting the workspace stops the link at once.
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${ws.id})`);
      expect(await shared(tx, token)).toEqual({ state: 'stopped', branding: publication(token).branding });
    });
  });

  it('counts the views of people outside the workspace, until the link expires (DR-01)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const { auditId, token } = await fillAudit(tx, ws.id, { createdBy: owner.id });
      const views = async () => {
        const [row] = await tx<{ link_views: number; viewed: boolean }[]>`
          select link_views, last_viewed_at is not null as viewed from public.audits where id = ${auditId}`;
        return row;
      };
      expect(await views()).toEqual({ link_views: 0, viewed: false });
      await asUser(tx, owner, (as) => as`select public.count_audit_view(${token})`);
      expect(await views()).toEqual({ link_views: 0, viewed: false });
      await asAnon(tx, (as) => as`select public.count_audit_view(${token})`);
      await asAnon(tx, (as) => as`select public.count_audit_view('not a token')`);
      const tom = await createUser(tx, 'tom');
      await asUser(tx, tom, (as) => as`select public.count_audit_view(${token})`);
      expect(await views()).toEqual({ link_views: 2, viewed: true });

      await tx`update public.audits set link_expires_at = now() - interval '1 second' where id = ${auditId}`;
      await asAnon(tx, (as) => as`select public.count_audit_view(${token})`);
      expect(await views()).toEqual({ link_views: 2, viewed: true });
      expect(await shared(tx, token)).toEqual({
        state: 'expired',
        branding: { owner: 'agency', name: 'Northlight Digital' },
        expired_at: expect.any(String) as string,
      });

      // Ninety more days from today once it has expired, and from its date while it has not.
      const extend = (user: TestUser) =>
        asUser(
          tx,
          user,
          (as) => as<{ days: number }[]>`
            select extract(day from public.extend_audit_link(${auditId}) - now())::int as days`,
        ).then(([row]) => row!.days);
      expect(await refusal(extend(tom))).toMatchObject({ hint: 'audit_not_found' });
      expect(await extend(await addMember(tx, ws.id, 'member'))).toBe(90);
      expect(await extend(owner)).toBe(180);
      expect(await shared(tx, token)).toMatchObject({ state: 'live' });
    });
  });

  it('prints the PDF one worker at a time, and gives up after its last attempt', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws, auditId } = await scored(tx);
      const token = newLinkToken();
      const now = new Date();
      expect(await claimAuditPdf(tx, auditId, now)).toBeNull();
      await publishAudit(tx, auditId, publication(token), now);
      expect(await due(tx, auditId)).toMatchObject({ state: 'published', pdfState: 'pending' });
      expect(await claimAuditPdf(tx, auditId, now)).toEqual({ workspaceId: ws.id, token, attempt: 1 });
      expect(await claimAuditPdf(tx, auditId, now)).toBeNull();
      for (let attempt = 1; attempt < AUDIT_PDF_ATTEMPTS; attempt += 1) {
        await failAuditPdf(tx, auditId, attempt);
        // Not at once: a PDF service that is being replaced has time to come back.
        const tries = (minutes: number) =>
          claimAuditPdf(
            tx,
            auditId,
            new Date(now.getTime() + attempt * AUDIT_PDF_STALE_MS + minutes * 60_000),
          );
        expect(await tries(-1)).toBeNull();
        expect(await tries(0)).toMatchObject({ attempt: attempt + 1 });
      }
      await failAuditPdf(tx, auditId, AUDIT_PDF_ATTEMPTS);
      expect(await shared(tx, token)).toMatchObject({ state: 'live', pdf: 'failed' });
      expect(await due(tx, auditId)).toBeUndefined();

      // Asked for again from the audit's page.
      const outsider = await createUser(tx, 'tom');
      expect(
        await refusal(asUser(tx, outsider, (as) => as`select public.request_audit_pdf(${auditId})`)),
      ).toMatchObject({ hint: 'audit_not_found' });
      await asUser(tx, owner, (as) => as`select public.request_audit_pdf(${auditId})`);
      expect(await claimAuditPdf(tx, auditId, now)).toMatchObject({ attempt: 1 });
      expect(await saveAuditPdf(tx, auditId, { key: `audits/${auditId}.pdf`, bytes: 812_345 }, now)).toBe(
        true,
      );
      expect(await shared(tx, token)).toMatchObject({ pdf: 'ready' });
      // A ready PDF is not printed again, and a second worker's print of it changes nothing.
      await asUser(tx, owner, (as) => as`select public.request_audit_pdf(${auditId})`);
      expect(await claimAuditPdf(tx, auditId, now)).toBeNull();
      expect(await saveAuditPdf(tx, auditId, { key: `audits/${auditId}.pdf`, bytes: 1 }, now)).toBe(true);
      const bytes = await tx<{ bytes: number }[]>`
        select pdf_bytes::int as bytes from public.audits where id = ${auditId}`;
      expect(bytes).toEqual([{ bytes: 812_345 }]);
      // One whose audit was deleted while it was printed is removed again.
      const gone = `audits/${randomUUID()}.pdf`;
      expect(await saveAuditPdf(tx, randomUUID(), { key: gone, bytes: 1 }, now)).toBe(false);
      expect(await tx`select key from private.files_to_delete where key = ${gone}`).toHaveLength(1);
    });
  });

  it('notes the client an audit became, in the same workspace only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const { auditId, projectId } = await fillAudit(tx, ws.id);
      const { projectId: client } = await fillWorkspace(tx, owner, ws.id, { invite: false });
      const other = await agency(tx);
      const { projectId: theirs } = await fillWorkspace(tx, other.owner, other.ws.id, { invite: false });
      const track = (user: TestUser, project: string) =>
        asUser(tx, user, (as) => as`select public.track_audit(${auditId}, ${project})`);
      for (const wrong of [theirs, projectId])
        expect(await refusal(track(owner, wrong))).toMatchObject({ hint: 'audit_not_found' });
      expect(await refusal(track(other.owner, theirs))).toMatchObject({ hint: 'audit_not_found' });
      await track(owner, client);
      const [audit] = await tx`select tracked_project_id from public.audits where id = ${auditId}`;
      expect(audit).toEqual({ tracked_project_id: client });
    });
  });
});

describe('deleting an audit (sections 4.6 and 4.9, SP-32)', () => {
  it('removes everything only it used at once, and keeps what it counted, cost and who deleted it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws, auditId, projectId, answerIds } = await scored(tx);
      const now = new Date();
      const pdf = `audits/${ws.id}/${auditId}/report.pdf`;
      const token = newLinkToken();
      await publishAudit(tx, auditId, publication(token), now);
      await saveAuditPdf(tx, auditId, { key: pdf, bytes: 900_000 }, now);
      // A client's check shares the first answer.
      const { projectId: client, promptId } = await fillWorkspace(tx, owner, ws.id, { invite: false });
      const checkId = await openCheck(tx, {
        workspaceId: ws.id,
        projectId: client,
        promptVersionId: promptId,
        scheduledFor: now,
        runsExpected: 1,
      });
      await tx`
        insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                         cache_key, task_id, answer_id, answered_at)
        select ${ws.id}, ${client}, ${promptId}, ${checkId}, n.engine, 1, n.cache_key, n.task_id, n.id, now()
        from public.answers n where n.id = ${answerIds[0]!}`;
      const raw = await tx<{ id: string; raw_object_key: string }[]>`
        select id, raw_object_key from public.answers where id = any(${tx.array(answerIds)}::uuid[])`;
      const tasks = await tx<{ task_id: string }[]>`
        select task_id from public.answer_links where audit_id = ${auditId}`;

      await asUser(tx, owner, (as) => as`select public.delete_audit(${auditId})`);

      expect(await shared(tx, token)).toBeNull();
      expect(await auditDetails(tx, auditId)).toBeNull();
      const [left] = await tx`
        select (select count(*)::int from public.projects where id = ${projectId}) as projects,
               (select count(*)::int from public.prompts where project_id = ${projectId}) as prompts,
               (select count(*)::int from public.answer_links where project_id = ${projectId}) as links,
               (select count(*)::int from public.answers where id = any(${tx.array(answerIds)}::uuid[])) as answers,
               (select count(*)::int from public.tasks
                where id = any(${tx.array(tasks.map((row) => row.task_id))}::uuid[])) as tasks`;
      expect(left).toEqual({ projects: 0, prompts: 0, links: 0, answers: 1, tasks: 1 });

      const files = await filesToDelete(tx, 1000);
      const own = raw.filter((row) => row.id !== answerIds[0]).map((row) => row.raw_object_key);
      expect(files).toEqual(expect.arrayContaining([pdf, ...own]));
      expect(files).not.toContain(raw.find((row) => row.id === answerIds[0])?.raw_object_key);
      await settleDeletedFiles(tx, { removed: [pdf], failed: own });
      const after = await filesToDelete(tx, 1000);
      expect(after).not.toContain(pdf);
      expect(after).toEqual(expect.arrayContaining(own));

      // It still counts against the plan, with what it cost, and the log says who deleted it.
      expect(await auditsUsed(tx, owner, ws.id)).toMatchObject({ audits_used: 1 });
      const [event] = await tx`
        select cost_micros::int as cost from public.usage_events where source = ${`audit:${auditId}`}`;
      expect(event).toEqual({ cost: 180 * 2400 });
      const [entry] = await tx`
        select action, actor_id, details from public.audit_log where entity = 'audit' and entity_id = ${auditId}`;
      expect(entry).toEqual({
        action: 'audit.deleted',
        actor_id: owner.id,
        details: { brand: 'Corvana CRM', domain: 'corvana.com' },
      });
    });
  });

  it('is for Owners, Admins and whoever ran it, once it has finished', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const admin = await addMember(tx, ws.id, 'admin');
      const member = await addMember(tx, ws.id, 'member');
      const outsider = await createUser(tx, 'tom');
      const remove = (user: TestUser, auditId: string) =>
        asUser(tx, user, (as) => as`select public.delete_audit(${auditId})`);
      const first = await fillAudit(tx, ws.id, { createdBy: owner.id });
      expect(await refusal(remove(outsider, first.auditId))).toMatchObject({ hint: 'audit_not_found' });
      expect(await refusal(remove(member, first.auditId))).toMatchObject({ hint: 'audit_not_yours' });
      await remove(admin, first.auditId);
      const own = await fillAudit(tx, ws.id, { createdBy: member.id });
      await remove(member, own.auditId);
      const running = await fillAudit(tx, ws.id, { createdBy: owner.id, state: 'collecting' });
      expect(await refusal(remove(owner, running.auditId))).toMatchObject({ hint: 'audit_running' });
      const [left] = await tx<{ id: string }[]>`select id from public.audits where workspace_id = ${ws.id}`;
      expect(left).toEqual({ id: running.auditId });
    });
  });

  it('queues the PDFs of a workspace that goes for good', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws } = await agency(tx);
      const { auditId } = await fillAudit(tx, ws.id);
      const key = `audits/${ws.id}/${auditId}/report.pdf`;
      await tx`update public.audits set pdf_state = 'ready', pdf_key = ${key}, pdf_bytes = 1 where id = ${auditId}`;
      await tx`delete from public.workspaces where id = ${ws.id}`;
      expect(await filesToDelete(tx, 1000)).toContain(key);
    });
  });
});

describe('the founders’ list and a workspace’s branding', () => {
  it('lists every audit with its times and cost, to the founders only (Gate 1)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const { auditId, projectId } = await fillAudit(tx, ws.id, { createdBy: owner.id });
      await meterAuditCalls(
        tx,
        { workspaceId: ws.id, projectId },
        [130_000, 20_000].map((costMicros) => ({
          costMicros,
          source: `audit-test:${auditId}:${costMicros}`,
        })),
        new Date(),
      );
      const list = (user: TestUser) =>
        asUser(
          tx,
          user,
          (as) => as<{ id: string; workspace_name: string; cost: number; models: number }[]>`
            select id, workspace_name, cost_micros::int as cost, model_micros::int as models, answers_returned
            from public.admin_audits()`,
        );
      expect(await refusal(list(owner))).toMatchObject({ hint: 'not_founder' });
      await tx`insert into public.platform_admins (user_id, note) values (${owner.id}, 'test')`;
      expect((await list(owner)).find((audit) => audit.id === auditId)).toEqual({
        id: auditId,
        workspace_name: 'Northlight Digital',
        cost: 760_000,
        models: 150_000,
        answers_returned: 236,
      });
    });
  });

  it('lets Owners and Admins set the branding every report carries, tidied, and Members read it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx);
      const admin = await addMember(tx, ws.id, 'admin');
      const member = await addMember(tx, ws.id, 'member');
      expect(await auditBranding(tx, ws.id)).toEqual({
        whiteLabel: true,
        workspaceName: 'Northlight Digital',
        branding: null,
      });
      await asUser(
        tx,
        owner,
        (as) => as`
          insert into public.workspace_branding (workspace_id, display_name, accent, footer, cta_label, cta_url)
          values (${ws.id}, '  Northlight   Digital ', '#3A49B8', ' ', 'Book a call', ' https://northlight.example/call ')`,
      );
      await asUser(
        tx,
        admin,
        (as) => as`
          update public.workspace_branding set logo = 'data:image/png;base64,iVBORw0KGgo='
          where workspace_id = ${ws.id}`,
      );
      expect((await auditBranding(tx, ws.id)).branding).toEqual({
        display_name: 'Northlight Digital',
        accent: '#3a49b8',
        logo: 'data:image/png;base64,iVBORw0KGgo=',
        footer: null,
        cta_label: 'Book a call',
        cta_url: 'https://northlight.example/call',
      });
      const [seen] = await asUser(
        tx,
        member,
        (as) => as`select display_name, updated_by from public.workspace_branding`,
      );
      expect(seen).toEqual({ display_name: 'Northlight Digital', updated_by: admin.id });

      const changed = await asUser(
        tx,
        member,
        (as) => as`update public.workspace_branding set footer = 'Mine' where workspace_id = ${ws.id}`,
      );
      expect(changed.count).toBe(0);
      const other = await agency(tx);
      const theirMember = await addMember(tx, other.ws.id, 'member');
      await expect(
        asUser(
          tx,
          theirMember,
          (as) => as`insert into public.workspace_branding (workspace_id) values (${other.ws.id})`,
        ),
      ).rejects.toThrow(/row-level security/);

      // Nothing that could run in a report's reader's browser.
      const set = (column: string, value: string) =>
        asUser(
          tx,
          owner,
          (as) => as`
            update public.workspace_branding set ${as(column)} = ${value} where workspace_id = ${ws.id}`,
        );
      await expect(set('cta_url', 'javascript:alert(1)')).rejects.toThrow(/check constraint/);
      await expect(set('logo', 'data:text/html;base64,PGI+')).rejects.toThrow(/check constraint/);
      await expect(set('logo', 'https://northlight.example/logo.png')).rejects.toThrow(/check constraint/);
      await expect(set('accent', 'red')).rejects.toThrow(/check constraint/);
    });
  });

  it('carries our branding where the plan has no white label (F1-13, F8-01)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws } = await agency(tx, 'free', 'brand');
      expect(await auditBranding(tx, ws.id)).toMatchObject({ whiteLabel: false });
    });
  });
});

describe('the brand workspace’s one project (SP-03)', () => {
  it('does not count its audits, before or after', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, ws } = await agency(tx, 'growth', 'brand');
      await fillAudit(tx, ws.id);
      await fillWorkspace(tx, owner, ws.id, { invite: false });
      await fillAudit(tx, ws.id);
      expect(
        await refusal(
          asUser(
            tx,
            owner,
            (as) => as`insert into public.projects (workspace_id, brand_name, market, language)
                       values (${ws.id}, 'Second brand', 'IN', 'en')`,
          ),
        ),
      ).toMatchObject({ hint: 'brand_workspace_has_project' });
    });
  });
});
