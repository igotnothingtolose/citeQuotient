import { createHash, randomUUID } from 'node:crypto';
import { MemoryRawStore, auditPdfObjectKey } from '@cq/adapters';
import type { AuditReport } from '@cq/audit';
import { JOB_NAMES, auditLinkPath, botUserAgent, type Engine } from '@cq/core';
import {
  AUDIT_PDF_STALE_MS,
  AUDIT_STAGE_STALE_MS,
  dueAudits,
  newLinkToken,
  submissionsPaused,
  type DueAudit,
  type PageRecord,
} from '@cq/db/pipeline';
import {
  DATABASE_URL,
  asUser,
  checkedDomain,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { auditsJob } from '../src/audit/audit';
import { askAgainLive } from '../src/audit/collect';
import type { AuditDeps } from '../src/audit/deps';
import { NO_MODELS, extractAnswer, type ExtractDeps } from '../src/extract/extract';
import type { ExtractionModels } from '../src/extract/project';
import { databasePageStore } from '../src/fetcher/store';
import { normalizeUrl } from '../src/fetcher/url';
import { collectTask } from '../src/pipeline/collect';
import { submitDue } from '../src/pipeline/submit';
import type { PageRead } from '../src/setup/site-check';
import { AuditModel } from './audit-model';
import { answerTask } from './fake-dataforseo';
import { harness, quiet, trackedPrompt } from './harness';
import { site, text } from './test-site';

// An instant audit through the worker (step 10 sections 4.1, 4.2, 4.6 and 4.9), from the checked domain
// to the published report: a fake DataForSEO with written answers, fake models, and the local Supabase
// database. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const QUESTIONS = 15;
const ANSWERS = QUESTIONS * 4 * 3;
const WRONG_PRICE = 'Its Starter plan costs ₹499 a month.';
const PDF = new TextEncoder().encode('%PDF-1.4 six pages');

type Json = Parameters<Tx['json']>[0];

/** An agency's audit of Corvana CRM as the web app starts it, with the worker's clock at its start. */
async function newAudit(
  tx: Tx,
  options: {
    readonly models?: ExtractionModels;
    /** The prospect's pages by path; by default home, about and pricing. */
    readonly pages?: Readonly<Record<string, string>>;
    readonly runAtOnce?: boolean;
    readonly rivals?: readonly string[];
    /** The PDF service; none by default. */
    readonly print?: AuditDeps['print'];
  } = {},
) {
  const { models = NO_MODELS, runAtOnce = true, rivals = [] } = options;
  const suffix = randomUUID().slice(0, 8);
  const owner = await createUser(tx, 'priya', { confirmed: true, domain: `${suffix}.test` });
  const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
  const request = await checkedDomain(tx, owner, ws.id, 'corvana.com');
  const intake = {
    domains: [{ request_id: request }],
    brand_name: 'Corvana CRM',
    // A category of this test's own, so no other test asks the same questions.
    category: `CRM software for team ${suffix}`,
    market: 'IN',
    language: 'en',
    rivals,
    questions: QUESTIONS,
    run_at_once: runAtOnce,
  };
  const [created] = await asUser(
    tx,
    owner,
    (as) => as<{ result: { audit_id: string } }[]>`
      select public.create_audit(${ws.id}, ${as.json(intake as unknown as Json)}) as result`,
  );
  const auditId = created!.result.audit_id;
  const [row] = await tx<{ project_id: string; created_at: Date }[]>`
    select project_id, created_at from public.audits where id = ${auditId}`;

  const h = harness(tx);
  h.fake.postTask = (body) => ({
    id: randomUUID(),
    status_code: 20100,
    status_message: 'Task Created.',
    cost: 0.0024,
    data: body,
  });
  const at = (minutes: number) => h.at(new Date(row!.created_at.getTime() + minutes * 60_000));
  at(0);

  const corvana = await site({
    '/robots.txt': text('User-agent: OAI-SearchBot\nDisallow: /\n'),
    '/llms.txt': text('# Corvana CRM\n'),
  });
  const pages = options.pages ?? {
    '/': 'Corvana CRM: sales software for small teams.',
    '/about': 'Corvana CRM was founded in Pune.',
    '/pricing': 'Corvana CRM Starter plan ₹799/month.',
  };
  const read = (url: string): PageRead => {
    const path = new URL(url).pathname;
    const found = pages[path];
    return {
      status: found === undefined ? 'not_checked' : 'ok',
      reason: found === undefined ? (path === '/' ? 'blocked' : 'not_found') : null,
      method: 'own',
      httpStatus: found === undefined ? null : 200,
      finalUrl: `${corvana.origin}${path}`,
      title: found === undefined ? null : 'Corvana CRM',
      text: found ?? null,
      jsonLd: [],
    };
  };
  const store = databasePageStore(tx);
  const files = new MemoryRawStore();
  const deps: AuditDeps = {
    fetcher: {
      store,
      userAgent: botUserAgent('https://app.citequotient.com'),
      contentParsing: null,
      contentParsingPaused: () => Promise.resolve(false),
      now: h.ctx.now,
      log: quiet,
      timeoutMs: 1_000,
      allowAddress: () => true,
    },
    readPage: (url) => Promise.resolve(read(url)),
    resolve: () => Promise.resolve('resolves'),
    models,
    files,
    print: options.print ?? null,
    product: { name: 'CiteQuotient', url: 'https://app.citequotient.com/sign-up' },
  };
  const job = auditsJob(deps);
  const extraction: ExtractDeps = { db: tx, models, now: h.ctx.now, log: quiet };
  return {
    owner,
    ws,
    auditId,
    projectId: row!.project_id,
    suffix,
    h,
    at,
    deps,
    files,
    store,
    tick: () => job(h.ctx),
    /** Runs the extraction jobs queued so far, as the extract queue does. */
    extractAll: async () => {
      const jobs = h.extracts.splice(0);
      for (const { data } of jobs) await extractAnswer(extraction, data);
      return jobs;
    },
    extraction,
  };
}

type Running = Awaited<ReturnType<typeof newAudit>>;

const auditRow = async (tx: Tx, auditId: string) => {
  const [row] = await tx<
    {
      state: string;
      failure: string | null;
      questions: { text: string; branded: boolean }[];
      site: { crawlers: { token: string; status: string }[]; llmsTxt: string; factsCheckedAt: string | null };
      report: AuditReport | null;
      branding: { owner: string; name: string } | null;
      link_token: string | null;
      timing: Record<string, unknown>;
      stage_attempts: number;
      cost_micros: number | null;
      answers_requested: number | null;
      answers_returned: number | null;
      pdf_state: string;
      pdf_bytes: number | null;
    }[]
  >`
    select state, failure, questions, site, report, branding, link_token, timing, stage_attempts::int as stage_attempts,
           cost_micros::int as cost_micros, answers_requested::int as answers_requested,
           answers_returned::int as answers_returned, pdf_state, pdf_bytes::int as pdf_bytes
    from public.audits where id = ${auditId}`;
  return row!;
};

const dueAudit = async (tx: Tx, projectId: string): Promise<DueAudit> =>
  (await dueAudits(tx)).find((audit) => audit.projectId === projectId)!;

const namesCorvana = (body: Readonly<Record<string, unknown>>) => /corvana/i.test(String(body.keyword));

/** What the engines say: the rivals for buyers' questions, a wrong price for the one about Corvana. */
function written(audit: Running, engine: Engine, id: string, body: Readonly<Record<string, unknown>>) {
  if (namesCorvana(body))
    return answerTask(engine, id, body, `Corvana CRM is simple to use. ${WRONG_PRICE}`, [
      'https://corvana.com/pricing',
    ]);
  return answerTask(
    engine,
    id,
    body,
    'PipeLoop is the usual pick for small teams, with Briskly close behind.',
    [reviewPage(audit), 'https://www.pipeloop.com/'],
  );
}

const reviewPage = (audit: Pick<Running, 'suffix'>) => `https://reviews-${audit.suffix}.example/best-crm`;

/** A page the fetcher has already, so nothing in these tests leaves the machine. */
async function keepPage(audit: Running, url: string, page: Partial<PageRecord>) {
  await audit.store.savePage(
    {
      normalized_url: normalizeUrl(new URL(url)),
      url,
      final_url: url,
      method: 'own',
      status: 'ok',
      reason: null,
      http_status: 200,
      content_type: 'text/html',
      title: null,
      text: null,
      other_text: null,
      last_modified: null,
      json_ld: [],
      truncated: false,
      bytes: 1_000,
      elapsed_ms: 100,
      cost_micros: 0,
      fetched_at: audit.h.ctx.now().toISOString(),
      ...page,
    },
    30 * 24 * 3_600_000,
  );
}

/** Makes the tasks ready and collects them, as their pingbacks would. */
async function collect(audit: Running, wanted: (engine: Engine, id: string) => boolean) {
  for (const [id, { engine, body }] of audit.h.fake.posted) {
    if (!wanted(engine, id)) continue;
    audit.h.fake.results.set(id, written(audit, engine, id, body));
    await collectTask(audit.h.ctx, { taskId: id, tag: String(body.tag) });
  }
}

/** Buyers' questions in the shape Claude Sonnet returns them, more than the 15 wanted. */
const drafted = (suffix: string) => ({
  questions: [
    ...['sales teams', 'real estate agents', 'startups', 'clinics', 'coaching centres', 'exporters'].map(
      (who) => ({ intent: 'discovery', text: `Best CRM for ${who} like ${suffix}` }),
    ),
    ...['Salesmint', 'spreadsheets', 'a diary', 'email folders'].map((what) => ({
      intent: 'comparison',
      text: `CRM software compared with ${what} for ${suffix}`,
    })),
    ...['lead follow-ups', 'missed calls', 'WhatsApp enquiries', 'sales reports'].map((what) => ({
      intent: 'problem',
      text: `Software to handle ${what} at ${suffix}`,
    })),
    ...['a 10-person team', 'a free trial', 'monthly billing', 'one user'].map((what) => ({
      intent: 'price',
      text: `CRM price for ${what} at ${suffix}`,
    })),
    { intent: 'brand', text: `How much does Corvana CRM cost for ${suffix}?` },
  ],
});

describe('an audit from the checked domain to its link (F1-01 to F1-15)', () => {
  it('drafts, asks, re-asks the stragglers in Live mode, checks the pages and publishes', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const model = new AuditModel({
        unknown: ['PipeLoop', 'Briskly'],
        facts: { facts: [{ field: 'price', value: 'Starter plan ₹799/month', page: 'pricing', sure: true }] },
        names: { names: [{ name: 'Corvana', devanagari: ['कोर्वाना'], generic: false }] },
        questions: drafted(randomUUID().slice(0, 8)),
        claims: [
          { fact_field: 'price', claimed_value: '₹499 a month', contradicts: true, quote: WRONG_PRICE },
        ],
        fixes: ({ fixes }) => ({
          fixes: fixes.map(({ id, title, detail }) => ({
            id,
            title: `First, ${title}`,
            detail,
            question_ids: [],
          })),
        }),
      });
      const printed: string[] = [];
      const audit = await newAudit(tx, {
        models: { current: model, byProvider: { anthropic: model } },
        print: (path) => {
          printed.push(path);
          return Promise.resolve(PDF);
        },
      });
      const { h, at, tick, auditId } = audit;
      await keepPage(audit, reviewPage(audit), {
        title: 'The best CRMs this year',
        text: 'We tried twelve tools.\nPipeLoop and Briskly suit most small teams.\nPrices start low.',
      });
      await keepPage(audit, 'https://www.pipeloop.com/', { title: 'PipeLoop', text: 'PipeLoop home.' });

      // Stages 2 and 4: the questions, and what the site says.
      at(0.4);
      expect((await tick()).done).toEqual(['prepare']);
      const ready = await auditRow(tx, auditId);
      expect(ready.state).toBe('collecting');
      expect(ready.questions).toHaveLength(QUESTIONS);
      expect(ready.questions.filter((question) => question.branded)).toHaveLength(1);
      expect(ready.timing).toMatchObject({ drafted: 24, site: 24, templates: 0 });
      expect(ready.site.llmsTxt).toBe('present');
      expect(ready.site.crawlers.find((crawler) => crawler.token === 'OAI-SearchBot')?.status).toBe(
        'blocked',
      );
      const facts = await tx`select field, value, source, confirmed_at from public.facts
                             where project_id = ${audit.projectId}`;
      expect([...facts]).toEqual([
        { field: 'price', value: 'Starter plan ₹799/month', source: 'website', confirmed_at: null },
      ]);

      // Stage 3: every question on four engines, three times, posted at once on the priority queue.
      expect((await tick()).done).toEqual(['submit']);
      expect(h.submits).toEqual([{ name: JOB_NAMES.submitDue, jobId: `submit-due-${auditId}`, data: {} }]);
      expect(await submitDue(h.ctx)).toMatchObject({ posted: ANSWERS, paused: false });
      expect(h.fake.calls.filter((call) => call.method === 'POST')).toHaveLength(4);

      // Stages 5 and 6: all but three come back and are read, whoever they name.
      at(4);
      const held = new Set(
        [...h.fake.posted]
          .filter(([, task]) => task.engine === 'gemini' && !namesCorvana(task.body))
          .slice(0, 3)
          .map(([id]) => id),
      );
      await collect(audit, (_engine, id) => !held.has(id));
      expect(h.extracts).toHaveLength(ANSWERS - 3);
      await audit.extractAll();
      expect((await tick()).done).toEqual(['pages']);
      expect((await tick()).done).toEqual([]);

      // Stage 7: at minute 6 the missing three are asked for again, once.
      at(6);
      const live: string[] = [];
      h.fake.liveTask = (body, engine) => {
        const id = randomUUID();
        live.push(id);
        return { ...written(audit, engine, id, body), cost: 0.004 };
      };
      expect((await tick()).done).toEqual(['live']);
      expect(h.fake.lives()).toHaveLength(3);
      const asked = h.fake.lives()[0]!.body as Record<string, unknown>[];
      expect(asked[0]).not.toHaveProperty('pingback_url');
      const liveTasks = await tx<{ provider_task_id: string; raw: string }[]>`
        select t.provider_task_id, n.raw_object_key as raw from public.tasks t
        join public.answers n on n.task_id = t.id where t.live_at is not null`;
      expect(liveTasks.map((task) => task.provider_task_id).sort()).toEqual([...live].sort());
      for (const task of liveTasks) expect(await h.raw.get(task.raw)).toContain('PipeLoop');
      // The overtaken request reports back: nothing more is collected or paid for.
      const [late] = held;
      const { body } = h.fake.posted.get(late!)!;
      expect(await collectTask(h.ctx, { taskId: late!, tag: String(body.tag) })).toMatchObject({
        outcome: 'duplicate',
      });

      // Stages 8 to 11, once the last three are read.
      at(6.5);
      expect((await tick()).done).toEqual([]);
      const [reading] = await audit.extractAll();
      expect((await tick()).done).toEqual(['close']);
      at(6.6);
      expect((await tick()).done).toEqual(['score']);
      // Stage 12: the PDF, printed from the link a prospect opens. The report did not wait for it.
      expect((await auditRow(tx, auditId)).pdf_state).toBe('pending');
      expect((await tick()).done).toEqual(['pdf']);
      expect((await tick()).running).toBe(0);

      const published = await auditRow(tx, auditId);
      expect(printed).toEqual([`/a/${published.link_token}`]);
      expect(await audit.files.getFile(auditPdfObjectKey(published.link_token!))).toEqual({
        body: PDF,
        contentType: 'application/pdf',
      });
      expect(published).toMatchObject({
        pdf_state: 'ready',
        pdf_bytes: PDF.byteLength,
        state: 'published',
        answers_requested: ANSWERS,
        answers_returned: ANSWERS,
        branding: { owner: 'agency', name: 'Northlight Digital' },
      });
      expect(published.link_token).toMatch(/^[\w-]{43}$/);
      expect(published.timing).toMatchObject({
        submitted: 24,
        live: 360,
        live_asked: 3,
        live_done: 360,
        live_answered: 3,
        closed: 390,
        extracted: 396,
        pages: 396,
        scored: 396,
        published: 396,
        engines: { gemini: { requested: 45, answered: 45, live: 3 } },
      });
      const report = published.report!;
      expect(report.headline).toContain('PipeLoop');
      expect(report.method.line).toContain(`${ANSWERS} of ${ANSWERS} answers returned`);
      expect(report.shareOfVoice.note).toContain('found in answers');
      expect(report.rivalPages.rows).toMatchObject([
        {
          url: reviewPage(audit),
          snippet: 'PipeLoop and Briskly suit most small teams.',
          named: ['PipeLoop', 'Briskly'],
        },
      ]);
      expect(report.wrongFacts.rows).toMatchObject([{ says: '₹499 a month', quote: WRONG_PRICE }]);
      expect(report.branded.rows).toHaveLength(1);
      expect(report.fixes.rows.length).toBeGreaterThan(0);
      // In the model's words, which say what the findings do.
      for (const fix of report.fixes.rows) expect(fix.title).toMatch(/^First, /);
      // The rivals it found are the report's own: the hidden project still has the prospect alone.
      const brands = await tx`select name, role from public.brands where project_id = ${audit.projectId}`;
      expect([...brands]).toEqual([{ name: 'Corvana CRM', role: 'client' }]);

      // What it cost is everything spent on it: both requests of the three, pages and model calls.
      const spent = await tx<{ kind: string; cost: number }[]>`
        select kind::text as kind, sum(cost_micros)::int as cost from public.usage_events
        where project_id = ${audit.projectId} group by kind order by kind`;
      expect(spent.find((row) => row.kind === 'answer')?.cost).toBe(ANSWERS * 2400 + 3 * 4000);
      expect(published.cost_micros).toBe(spent.reduce((sum, row) => sum + row.cost, 0));

      // An answer whose job comes late is not read for a report that is out already.
      const calls = model.extractionCalls;
      expect(await extractAnswer(audit.extraction, reading!.data)).toEqual({ outcome: 'audit_over' });
      expect(model.extractionCalls).toBe(calls);
    });
  }, 120_000);

  it('publishes with what came back when an engine is silent, no model answers and the site refuses readers', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx, { pages: {}, rivals: ['PipeLoop'] });
      const { h, at, tick, auditId } = audit;
      await keepPage(audit, reviewPage(audit), { status: 'not_checked', reason: 'robots' });
      await keepPage(audit, 'https://www.pipeloop.com/', { title: 'PipeLoop', text: 'PipeLoop home.' });
      await tick();
      const ready = await auditRow(tx, auditId);
      expect(ready.state).toBe('collecting');
      // The questions come from the templates, and nothing is claimed about the site.
      expect(ready.questions).toHaveLength(QUESTIONS);
      expect(ready.timing).toMatchObject({ templates: QUESTIONS });
      expect(ready.site.factsCheckedAt).toBeNull();

      await tick();
      await submitDue(h.ctx);
      at(5);
      await collect(audit, (engine) => engine !== 'gemini');
      await audit.extractAll();
      // Live has nothing for Gemini either: a search error each time, not charged.
      h.fake.liveTask = (body) => ({
        id: randomUUID(),
        status_code: 40101,
        status_message: 'Search Engine Error.',
        cost: 0,
        data: body,
        result: null,
      });
      at(6);
      expect((await tick()).done).toEqual(['live']);
      at(6.5);
      expect((await tick()).done).toEqual(['pages']);
      at(8.9);
      expect((await tick()).done).toEqual([]);
      at(9);
      expect((await tick()).done).toEqual(['close']);
      at(9.1);
      expect((await tick()).done).toEqual(['score']);
      const { state, report, answers_returned: returned, cost_micros: cost } = await auditRow(tx, auditId);
      expect({ state, returned }).toEqual({ state: 'published', returned: (ANSWERS * 3) / 4 });
      // Gemini's requests were charged when they were posted, so the audit's cost has them too.
      const [spent] = await tx<{ cost: number }[]>`
        select coalesce(sum(cost_micros), 0)::int as cost from public.usage_events
        where project_id = ${audit.projectId}`;
      expect(cost).toBe(spent!.cost + (ANSWERS / 4) * 2400);
      const [notes] = report!.method.notes;
      expect(notes).toContain('Gemini 0 of 45');
      expect(notes).toContain('read for known brand names only');
      expect(report!.headline).toContain('PipeLoop');
      expect(report!.wrongFacts.rows).toEqual([]);
      expect(report!.rivalPages.rows).toEqual([]);
    });
  }, 120_000);

  it('stops when fewer than half the answers came back, and gives the audit back to the plan', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx, { rivals: ['PipeLoop'] });
      const { h, at, tick, auditId } = audit;
      await tick();
      await tick();
      // DataForSEO's balance runs out after the first engine's questions (40200).
      let posts = 0;
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
      h.fake.postCall = () => {
        posts += 1;
        return json({ status_code: 40200, status_message: 'Payment Required.', tasks: [] });
      };
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 0, paused: true });
      expect(posts).toBe(1);
      expect(h.alerts.map((alert) => alert.kind)).toEqual(['payment_required']);
      at(6);
      // Nothing is asked for in Live mode while submissions are paused.
      await tick();
      expect(h.fake.lives()).toHaveLength(0);
      at(9);
      expect((await tick()).done).toEqual(['close']);
      expect(await auditRow(tx, auditId)).toMatchObject({ state: 'failed', failure: 'paused' });
      const used = await tx`select 1 from public.usage_events where source = ${`audit:${auditId}`}`;
      expect(used).toHaveLength(0);
      // Nothing of it is posted once the founders lift the pause.
      const [waiting] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.tasks t
        where t.state in ('pending', 'posting')
          and t.id in (select l.task_id from public.answer_links l where l.audit_id = ${auditId})`;
      expect(waiting!.n).toBe(0);
    });
  }, 60_000);

  it('waits for the questions to be edited when that was chosen, without counting the time', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx, { runAtOnce: false });
      audit.at(0.5);
      expect((await audit.tick()).done).toEqual(['prepare']);
      const row = await auditRow(tx, audit.auditId);
      expect(row).toMatchObject({ state: 'review', timing: { drafted: 0, site: 0 } });
      expect(row.questions).toHaveLength(QUESTIONS);
      expect((await audit.tick()).running).toBe(0);
    });
  });
});

describe('restarts and failures (sections 4.1 and 4.9)', () => {
  it('leaves a stage to the worker that has it, and takes it over when that worker died', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx);
      const taken = audit.h.ctx.now();
      await tx`update public.audits set stage_claimed_at = ${taken.toISOString()}, stage_attempts = 1
               where id = ${audit.auditId}`;
      audit.at(1);
      expect((await audit.tick()).done).toEqual([]);
      audit.h.at(new Date(taken.getTime() + AUDIT_STAGE_STALE_MS + 1_000));
      expect((await audit.tick()).done).toEqual(['prepare']);
      expect((await auditRow(tx, audit.auditId)).state).toBe('collecting');
    });
  });

  it('tries a stage that fails three times, then stops the audit and tells the founders each time', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx);
      const job = auditsJob({
        ...audit.deps,
        resolve: () => Promise.reject(new Error('the resolver is broken')),
      });
      for (const attempt of [1, 2]) {
        await expect(job(audit.h.ctx)).rejects.toThrow(
          `audit ${audit.auditId}: the prepare step failed (the resolver is broken)`,
        );
        expect(await auditRow(tx, audit.auditId)).toMatchObject({
          state: 'drafting',
          stage_attempts: attempt,
        });
      }
      await expect(job(audit.h.ctx)).rejects.toThrow('the resolver is broken');
      expect(await auditRow(tx, audit.auditId)).toMatchObject({ state: 'failed', failure: 'stopped' });
      expect((await job(audit.h.ctx)).running).toBe(0);
    });
  });

  it('stops an audit whose stage brought the worker down three times', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx);
      await tx`update public.audits set stage_claimed_at = ${audit.h.ctx.now().toISOString()}, stage_attempts = 3
               where id = ${audit.auditId}`;
      audit.at(3);
      await audit.tick();
      expect(await auditRow(tx, audit.auditId)).toMatchObject({ state: 'failed', failure: 'stopped' });
    });
  });

  it('removes the stored files of deleted audits, and keeps trying one it could not', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await newAudit(tx);
      const keys = [`reports/${randomUUID()}.pdf`, `reports/${randomUUID()}.pdf`];
      for (const key of keys) {
        await audit.files.putFile(key, new Uint8Array([1]), 'application/pdf');
        await tx`insert into private.files_to_delete (key) values (${key})`;
      }
      const job = auditsJob({
        ...audit.deps,
        files: {
          putFile: audit.files.putFile.bind(audit.files),
          deleteFile: (key) =>
            key === keys[1] ? Promise.reject(new Error('R2 is away')) : audit.files.deleteFile(key),
        },
      });
      expect((await job(audit.h.ctx)).files).toBe(1);
      expect(await audit.files.getFile(keys[0]!)).toBeNull();
      const left = await tx<{ key: string; attempts: number }[]>`
        select key, attempts::int as attempts from private.files_to_delete where key in ${tx(keys)}`;
      expect([...left]).toEqual([{ key: keys[1], attempts: 1 }]);
      // Looked for every ten seconds, not at every look.
      expect((await job(audit.h.ctx)).files).toBe(0);
    });
  });
});

describe('the report’s PDF (F1-13, SP-28, section 4.5)', () => {
  /** An audit that has been published, whose PDF is wanted from this service. */
  async function published(tx: Tx, print: AuditDeps['print']) {
    const audit = await newAudit(tx, { print });
    const token = newLinkToken();
    await tx`
      update public.audits
      set state = 'published', started_at = created_at, submitted_at = created_at, closed_at = created_at,
          published_at = created_at, report = ${tx.json({ version: 1 })}, branding = ${tx.json({ name: 'Northlight' })},
          link_token = ${token}, link_hash = ${createHash('sha256').update(token).digest('hex')},
          link_expires_at = created_at + interval '90 days', answers_requested = ${ANSWERS},
          answers_returned = ${ANSWERS}, cost_micros = 0, pdf_state = 'pending'
      where id = ${audit.auditId}`;
    return { ...audit, token, key: auditPdfObjectKey(token) };
  }

  it('is tried three times, two minutes apart, and then left: the web report stands', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const tries: string[] = [];
      const audit = await published(tx, (path) => {
        tries.push(path);
        return Promise.reject(new Error('the PDF service answered HTTP 502'));
      });
      const pause = AUDIT_PDF_STALE_MS / 60_000;
      for (const attempt of [0, 1, 2]) {
        audit.at(attempt * pause);
        await expect(audit.tick()).rejects.toThrow('the pdf step failed (the PDF service answered HTTP 502)');
        // Not again at the next look.
        expect((await audit.tick()).done).toEqual([]);
      }
      audit.at(5 * pause);
      expect((await audit.tick()).running).toBe(0);
      expect(tries).toEqual(Array(3).fill(auditLinkPath(audit.token)));
      expect(await auditRow(tx, audit.auditId)).toMatchObject({ state: 'published', pdf_state: 'failed' });

      // A member may ask again, which starts over.
      await asUser(tx, audit.owner, (as) => as`select public.request_audit_pdf(${audit.auditId})`);
      await expect(audit.tick()).rejects.toThrow('the pdf step failed');
      expect((await auditRow(tx, audit.auditId)).pdf_state).toBe('pending');
    });
  });

  it('that was asked for is given up at once where there is no PDF service', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await published(tx, null);
      expect((await audit.tick()).done).toEqual(['pdf']);
      expect((await auditRow(tx, audit.auditId)).pdf_state).toBe('failed');
    });
  });

  it('does not outlive an audit that was deleted while it was printed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await published(tx, async () => {
        await tx`delete from public.audits where id = ${audit.auditId}`;
        return PDF;
      });
      await audit.tick();
      expect(await audit.files.getFile(audit.key)).not.toBeNull();
      audit.at(1);
      expect((await audit.tick()).files).toBe(1);
      expect(await audit.files.getFile(audit.key)).toBeNull();
    });
  });
});

describe('the straggler rule, call by call (F1-08, section 4.5)', () => {
  /** One prompt on four engines, three runs each, whose audit has waited long enough. */
  async function waiting(tx: Tx, options: { readonly raw?: MemoryRawStore } = {}) {
    const p = await trackedPrompt(tx, 'alice', 'priority');
    const h = harness(tx, options);
    const due = await dueAudit(tx, p.projectId);
    h.at(new Date(due.startedAt!.getTime() + 6 * 60_000));
    const deps = { files: options.raw ?? h.raw } as unknown as AuditDeps;
    return { ...p, h, due, deps };
  }
  type Waiting = Awaited<ReturnType<typeof waiting>>;

  /** Everything is in but one Gemini answer, whose Live request is about to be made. */
  async function allButOne({ h }: Waiting) {
    await submitDue(h.ctx);
    const [first] = [...h.fake.posted].filter(([, task]) => task.engine === 'gemini');
    const [id, task] = first!;
    for (const [other, { body }] of h.fake.posted) {
      h.fake.ready(other);
      if (other !== id) await collectTask(h.ctx, { taskId: other, tag: String(body.tag) });
    }
    return { id, collect: () => collectTask(h.ctx, { taskId: id, tag: String(task.body.tag) }) };
  }
  /** Answers queued to be read; one queued twice has the same job id, so BullMQ reads it once. */
  const queued = ({ h }: Waiting) => new Set(h.extracts.map((job) => job.jobId)).size;
  const answerOf = async (tx: Tx, providerTaskId: string) => {
    const [answer] = await tx<{ markdown: string; cost: number; raw: string }[]>`
      select n.markdown, n.cost_micros::int as cost, n.raw_object_key as raw
      from public.answers n join public.tasks t on t.id = n.task_id where t.provider_task_id = ${providerTaskId}`;
    return answer!;
  };

  const tasks = (tx: Tx, ids: readonly string[]) => tx<
    { state: string; attempt: number; cost: number; status_message: string | null }[]
  >`
    select state::text as state, attempt::int as attempt, cost_micros::int as cost, status_message
    from public.tasks where id = any(${tx.array([...ids])}::uuid[]) order by id`;

  it('keeps the first answer, whichever request gave it, and counts both as paid', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = await waiting(tx);
      const { h, due, deps, taskIds } = audit;
      const first = await allButOne(audit);
      // The first request answers while its Live call is on its way.
      h.fake.liveTask = async (body, engine) => {
        await first.collect();
        return { ...answerTask(engine, randomUUID(), body, 'Said second.'), cost: 0.004 };
      };
      await askAgainLive(h.ctx, deps, due);
      expect(h.fake.lives()).toHaveLength(1);
      expect(queued(audit)).toBe(12);
      const answer = await answerOf(tx, first.id);
      expect(answer.markdown).not.toContain('Said second.');
      expect(answer.raw).toContain(first.id);
      // $0.0012 for the first request (this fake's price) and $0.004 for the Live one.
      expect(answer.cost).toBe(5200);
      expect(new Set((await tasks(tx, taskIds)).map((task) => task.state))).toEqual(new Set(['collected']));
    });
  });

  it('removes the raw copy of a Live answer that is beaten while it is being stored', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const late = randomUUID();
      let beaten: () => Promise<unknown> = () => Promise.resolve();
      class Overtaken extends MemoryRawStore {
        override async put(key: string, body: string): Promise<void> {
          await super.put(key, body);
          if (key.includes(late)) await beaten();
        }
      }
      const raw = new Overtaken();
      const audit = await waiting(tx, { raw });
      const { h, due, deps } = audit;
      const first = await allButOne(audit);
      beaten = first.collect;
      h.fake.liveTask = (body, engine) => ({
        ...answerTask(engine, late, body, 'Said second.'),
        cost: 0.004,
      });
      await askAgainLive(h.ctx, deps, due);
      const answer = await answerOf(tx, first.id);
      expect(answer.markdown).not.toContain('Said second.');
      expect(answer.cost).toBe(5200);
      expect(await raw.get(answer.raw)).not.toBeNull();
      expect(await raw.get(answer.raw.replace(first.id, late))).toBeNull();
      expect(queued(audit)).toBe(12);
    });
  });

  it('leaves a failed first request to Live while that call is on its way, then retries it as always', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { h, due, deps } = await waiting(tx);
      await submitDue(h.ctx);
      const [first] = [...h.fake.posted].filter(([, task]) => task.engine === 'ai_mode');
      const failed = { status_code: 40101, status_message: 'Search Engine Error.', result: null };
      h.fake.ready(first![0], failed);
      const job = { taskId: first![0], tag: String(first![1].body.tag) };
      const outcomes: string[] = [];
      h.fake.liveTask = async (body) => {
        if (body.tag === first![1].body.tag) outcomes.push((await collectTask(h.ctx, job)).outcome);
        return { id: randomUUID(), cost: 0, data: body, ...failed };
      };
      const asked = h.ctx.now();
      await askAgainLive(h.ctx, deps, due);
      expect(outcomes).toEqual(['left_to_live']);
      h.at(new Date(asked.getTime() + 160_000));
      expect((await collectTask(h.ctx, job)).outcome).toBe('retried');
    });
  });

  it('puts a question that was never posted back on the queue when Live has no answer for it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { h, due, deps, taskIds } = await waiting(tx);
      h.fake.liveTask = () => Promise.reject(new TypeError('fetch failed'));
      await askAgainLive(h.ctx, deps, due);
      expect(h.fake.lives()).toHaveLength(12);
      const rows = await tasks(tx, taskIds);
      expect(new Set(rows.map((task) => task.state))).toEqual(new Set(['pending']));
      expect(await submitDue(h.ctx)).toMatchObject({ posted: 12 });
      // Asked once per audit: the next look finds nothing to ask again.
      await askAgainLive(h.ctx, deps, due);
      expect(h.fake.lives()).toHaveLength(12);
    });
  });

  it('stops at a refusal for the balance, pauses submissions and tells the founders', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { h, due, deps, taskIds } = await waiting(tx);
      h.fake.liveTask = (body) => ({
        id: randomUUID(),
        status_code: 40210,
        status_message: 'Insufficient Funds.',
        cost: 0,
        data: body,
        result: null,
      });
      await askAgainLive(h.ctx, deps, due);
      expect(await submissionsPaused(tx)).toBe(true);
      expect(h.alerts.map((alert) => alert.kind)).toEqual(['payment_required']);
      expect(new Set((await tasks(tx, taskIds)).map((task) => task.state))).toEqual(new Set(['pending']));
    });
  });

  it('asks for nothing once the audit must close', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { h, due, deps } = await waiting(tx);
      h.at(new Date(due.startedAt!.getTime() + 9 * 60_000));
      await askAgainLive(h.ctx, deps, due);
      expect(h.fake.lives()).toHaveLength(0);
    });
  });
});
