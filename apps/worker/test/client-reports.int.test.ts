import { clientReportPdfObjectKey, MemoryRawStore } from '@cq/adapters';
import { reportLinkPath, weekKey, type Engine, type StoredBrand } from '@cq/core';
import { cancelStoppedDeliveries, computeMetricWeek } from '@cq/db/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  webCitation,
  type FilledRun,
  type Tx,
} from '@cq/db/testing';
import type { EmailMessage, SendOutcome } from '@cq/emails/transport';
import type { JsonRequest, LlmOutcome } from '@cq/extraction';
import { readClientReport, readReportBranding, type ClientReport } from '@cq/reports';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import type { ReportDeps } from '../src/reports/deps';
import { mailer } from '../src/reports/mailer';
import { reportsJob, type ReportsSummary } from '../src/reports/reports';
import { NOT_SENT } from '../src/reports/send';
import { FakeModel } from './fake-model';

/*
 * A client report from its schedule to its reader's mailbox (step 13; F6-06 to F6-10, F6-14), with
 * stand-ins for the model, the PDF service and the mail service, and the local Supabase database. Every
 * test runs in a transaction that is rolled back.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const at = (time: string) => new Date(`2026-${time}Z`);
const MINUTE_MS = 60_000;
/** For the tests that fill nine weeks, or several projects: CI's runner takes its time. */
const LONG_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** 7:00 and 9:00 in India on 1 December. */
const SEVEN = at('12-01T01:30:00');
const NINE = at('12-01T03:30:00');
const NOTHING: ReportsSummary = { filed: 0, made: 0, printed: 0, sent: 0, told: 0 };

const PDF = new TextEncoder().encode('%PDF-1.7 a report');
const refusal = (over: Partial<Extract<SendOutcome, { ok: false }>>): SendOutcome => ({
  ok: false,
  reason: 'later',
  status: 503,
  code: null,
  waitMs: null,
  ...over,
});

/** Claude Sonnet, which answers with the sentences it is given. */
class Writer extends FakeModel {
  readonly asked: JsonRequest[] = [];
  constructor(private readonly replies: (((facts: string[]) => unknown) | Error)[]) {
    super();
  }
  override reason(request: JsonRequest): Promise<LlmOutcome> {
    this.asked.push(request);
    const reply = this.replies.shift();
    if (reply === undefined) return Promise.reject(new Error('no reply scripted'));
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({
      provider: 'anthropic',
      model: 'claude-sonnet-5-6',
      timing: 'realtime',
      usage: {
        inputTokens: 1_500,
        outputTokens: 150,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
      },
      costMicros: 6_700,
      latencyMs: 2_000,
      status: 'ok',
      json: reply((JSON.parse(request.input) as { facts: string[] }).facts),
    });
  }
}

/** The Thursdays its questions are asked on: enough for a month to be compared with the one before. */
const FEW = ['10-29', '11-19', '11-26'];
const EVERY = ['10-01', '10-08', '10-15', '10-22', '10-29', '11-05', '11-12', '11-19', '11-26'];

interface World {
  readonly days?: readonly string[];
  readonly hold?: boolean;
  readonly readers?: Readonly<Record<string, string>>;
  readonly writer?: Writer;
  readonly answers?: SendOutcome[];
  readonly mail?: boolean;
  readonly print?: ReportDeps['print'];
  /** Something in the worker fails while the report is made. */
  readonly broken?: boolean;
}

/**
 * An agency's client with three questions and one that names it, asked on Thursdays of October and
 * November; PipeLoop comes first in most answers, and the client gains in November.
 */
async function start(tx: Tx, world: World = {}) {
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.projects set status = 'archived' where status <> 'archived'`;
  await cancelStoppedDeliveries(tx);
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const rows = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const project = { workspaceId: ws.id, projectId: rows.projectId };
  await asUser(
    tx,
    priya,
    (as) => as`
      insert into public.workspace_branding (workspace_id, display_name, sender_name, reply_to, footer, accent)
      values (${ws.id}, 'Northlight', 'Northlight Reports', 'hello@northlight.example',
              'Northlight Digital, Pune', '#1f4d8f')`,
  );
  const client = { brand_id: rows.clientBrandId, name: 'Corvana', role: 'client' } as const;
  const rival = { brand_id: rows.rivalBrandId, name: 'PipeLoop', role: 'rival' } as const;
  const questions = [
    rows.promptId,
    await fillPrompt(tx, project, 'which crm suits a small shop'),
    await fillPrompt(tx, project, 'crm with whatsapp for a clinic'),
  ];
  const branded = await fillPrompt(tx, project, 'is corvana any good', { branded: true });
  const answer =
    (index: number, late: boolean) =>
    (engine: Engine, run: number): Omit<FilledRun, 'engine' | 'run'> => ({
      names: [
        ...(run < 3 ? [{ ...rival, sentiment: 'positive', phrases: ['easy to set up'] } as const] : []),
        // From November on the first question names the client on every engine, and ChatGPT on all three.
        ...((late && (index === 0 || engine === 'chatgpt')) || (index === 0 && engine === 'gemini')
          ? [{ ...client, sentiment: 'positive', phrases: ['fair price'] } as const]
          : []),
      ] satisfies readonly Partial<StoredBrand>[],
      cites: [
        webCitation('https://crmreview.example/best'),
        ...(engine === 'ai_mode' ? [webCitation('https://corvana.com/pricing', { class: 'own' })] : []),
      ],
    });
  for (const day of world.days ?? FEW) {
    const late = day >= '11';
    for (const [index, promptId] of questions.entries())
      await fillCheck(tx, project, {
        promptId,
        at: `2026-${day}T06:00:00Z`,
        runs: everyRun(answer(index, late)),
      });
    await fillCheck(tx, project, {
      promptId: branded,
      at: `2026-${day}T06:00:00Z`,
      runs: everyRun((engine, run) => ({
        names: [{ ...client, sentiment: 'neutral' }],
        // One run saying something odd is chance; two of three is what the engine tells people.
        claims:
          late && engine === 'chatgpt' && run < 3
            ? [
                {
                  fact_field: 'price',
                  claimed_value: '₹499',
                  contradicts: true,
                  quote: 'Corvana starts at ₹499',
                },
              ]
            : [],
      })),
    });
    await computeMetricWeek(tx, project.projectId, weekKey(at(`${day}T06:00:00`)), SEVEN);
  }
  await tx`delete from public.metric_requests`;
  await tx`
    insert into public.report_schedules (workspace_id, project_id, kind, enabled, send_on, hold, since)
    values (${ws.id}, ${project.projectId}, 'monthly', true, 'first_of_month', ${world.hold ?? false},
            ${at('11-10T10:00:00')})`;
  for (const [name, zone] of Object.entries(world.readers ?? { Meera: 'Asia/Kolkata' }))
    await asUser(
      tx,
      priya,
      (as) => as`
        select public.add_report_recipient(${project.projectId}, ${`${name.toLowerCase()}@corvana.example`},
                                           ${`${name} Rao`}, null, ${zone})`,
    );

  let now = SEVEN;
  const store = new MemoryRawStore();
  const sent: { message: EmailMessage; key: string }[] = [];
  const printed: string[] = [];
  const log: string[] = [];
  const answers = [...(world.answers ?? [])];
  const deps: ReportDeps = {
    db: tx,
    models: {
      current: null,
      get byProvider() {
        if (world.broken) throw new Error('something is broken');
        return world.writer ? { anthropic: world.writer } : {};
      },
    },
    files: store,
    print:
      world.print === undefined
        ? (path) => {
            printed.push(path);
            return Promise.resolve(PDF);
          }
        : world.print,
    mail:
      world.mail === false
        ? null
        : mailer(
            (message, key) => {
              sent.push({ message, key });
              return Promise.resolve(answers.shift() ?? { ok: true, id: `email-${sent.length}` });
            },
            () => now,
          ),
    appUrl: 'https://app.example.com',
    product: { name: 'CiteQuotient' },
    now: () => now,
    log: { info: (line: string) => log.push(line), warn: (line: string) => log.push(line) },
  };
  const look = reportsJob(deps);
  const row = async () => {
    const [found] = await tx<Record<string, unknown>[]>`
      select r.*, r.period_from::text as period_from, l.token, l.agency_path
      from public.client_reports r left join public.client_links l on l.report_id = r.id
      where r.project_id = ${project.projectId} order by r.created_at desc limit 1`;
    return found as Record<string, unknown>;
  };
  return {
    priya,
    project,
    store,
    sent,
    printed,
    log,
    look,
    row,
    report: async () => readClientReport((await row()).report)!,
    deliveries: () =>
      tx<Record<string, unknown>[]>`
        select * from public.report_deliveries where project_id = ${project.projectId} order by created_at, email`,
    /** Moves the test's clock. The database queues emails by its own, so their times are set to match. */
    clock: async (time: Date) => {
      now = time;
      await tx`
        update public.report_deliveries d
        set due_at = coalesce((r.send_on + time '09:00') at time zone p.time_zone, ${time})
        from public.client_reports r, public.report_recipients p
        where r.id = d.report_id and p.id = d.recipient_id and d.state = 'due'
          and d.project_id = ${project.projectId}`;
    },
  };
}

/** What the model may say of this month: its own facts, word for word. */
const fromFacts = (facts: string[]) => ({
  sentences: facts.filter((fact) => /share of voice|won|mention rate/i.test(fact)).slice(0, 3),
});

describe('a monthly report, from its schedule to its reader', () => {
  it(
    'is made at 7:00 of the stored numbers, printed, and emailed at 9:00 in the agency’s name',
    async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const { look, row, report, deliveries, clock, sent, printed, store } = await start(tx, {
          days: EVERY,
        });
        await clock(new Date(SEVEN.getTime() - MINUTE_MS));
        expect(await look()).toEqual(NOTHING);
        await clock(SEVEN);
        expect(await look()).toMatchObject({ filed: 1, made: 1, sent: 0 });

        const made = await report();
        expect(made).toMatchObject({
          kind: 'monthly',
          title: 'November 2026 report',
          client: 'Corvana CRM',
          from: '2026-11-01',
          to: '2026-12-01',
          soFar: false,
          baseline: false,
          madeAt: SEVEN.toISOString(),
        });
        const stored = await row();
        expect(stored).toMatchObject({
          state: 'released',
          trigger: 'schedule',
          released_by: null,
          baseline: false,
          agency_path: 'northlight',
        });
        expect(readReportBranding(stored.branding)).toMatchObject({
          owner: 'agency',
          name: 'Northlight',
          sender: 'Northlight Reports',
          replyTo: 'hello@northlight.example',
          accent: '#1f4d8f',
        });

        // Printed from the page its client opens, and kept under a name nobody can guess.
        await clock(new Date(SEVEN.getTime() + MINUTE_MS));
        if (printed.length === 0) expect(await look()).toMatchObject({ printed: 1 });
        const path = reportLinkPath('northlight', stored.token as string);
        expect(printed).toEqual([path]);
        const key = clientReportPdfObjectKey(stored.token as string);
        expect(await row()).toMatchObject({ pdf_state: 'ready', pdf_key: key, pdf_bytes: PDF.byteLength });
        expect((await store.getFile(key))?.contentType).toBe('application/pdf');
        expect(sent).toEqual([]);

        await clock(new Date(NINE.getTime() - 1_000));
        expect(await look()).toMatchObject({ sent: 0 });
        await clock(NINE);
        expect(await look()).toMatchObject({ sent: 1 });
        expect(await look()).toMatchObject({ sent: 0 });

        const [reader] = await tx<{ unsubscribe_token: string }[]>`
        select unsubscribe_token from public.report_recipients where email = 'meera@corvana.example'`;
        const [delivery] = await deliveries();
        expect(sent).toHaveLength(1);
        const { message, key: once } = sent[0]!;
        expect(message).toMatchObject({
          to: 'meera@corvana.example',
          subject: 'Your November AI visibility report for Corvana CRM',
          fromName: 'Northlight Reports',
          mailbox: 'reports',
          replyTo: 'hello@northlight.example',
          headers: {
            'List-Unsubscribe': `<https://app.example.com/u/${reader!.unsubscribe_token}/one-click>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
          attachments: [{ filename: 'Corvana CRM - November 2026 report.pdf', content: PDF }],
          tags: { delivery: delivery!.id },
        });
        expect(once).toBe(`report-delivery/${delivery!.id as string}`);
        expect(message.text).toContain('Hi Meera Rao, your November report is ready.');
        expect(message.text).toContain(`https://app.example.com${path}`);
        expect(message.text).toContain(`https://app.example.com/u/${reader!.unsubscribe_token}`);
        expect(message.text).toContain('The same report is attached as a PDF.');
        // Nothing of ours, in the email or in what is stored for the pages (F6-15).
        expect(JSON.stringify([message.subject, message.html, message.text, message.fromName])).not.toMatch(
          /citequotient/i,
        );
        expect(JSON.stringify([stored.report, stored.branding])).not.toMatch(/citequotient/i);
        expect(await deliveries()).toMatchObject([
          { state: 'sent', sent_at: NINE, provider_id: 'email-1', with_pdf: true, failure: null },
        ]);
      });
    },
    LONG_MS,
  );

  it(
    'counts what the answers say, the same as the metric layer does (SP-34)',
    async () => {
      await inRolledBackTransaction(sql, async (tx) => {
        const { look, report } = await start(tx, { days: EVERY });
        await look();
        const made = (await report()) as Extract<ClientReport, { kind: 'monthly' }>;
        // 3 questions, 4 engines, 3 runs, 4 Thursdays; the question that names the client is apart (F2-04).
        const mentions = made.metrics.find((metric) => metric.metric === 'mention_rate')!;
        // The first question on all 12 runs, and ChatGPT's 3 on each of the other two: 18 of 36 answers.
        expect(mentions.now.text).toBe('50.0%');
        // In October Gemini alone, on the first question: 3 of 36.
        expect(mentions.before?.text).toBe('8.3%');
        expect(JSON.stringify(made)).toContain('144');
        // Won: the first question on three more engines, and the other two on ChatGPT.
        expect(made.moves).toMatchObject({ won: 5, lost: 0 });
        expect(JSON.stringify(made)).toContain('₹499');
        expect(made.evidence.length).toBeGreaterThan(0);
      });
    },
    LONG_MS,
  );

  it('goes at 9:00 on each reader’s own clock', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, clock, sent } = await start(tx, {
        readers: { Meera: 'Asia/Kolkata', Nadia: 'Europe/London', Owen: 'America/New_York' },
      });
      await look();
      await clock(new Date(SEVEN.getTime() + MINUTE_MS));
      await look();
      const to = () => sent.map(({ message }) => message.to.split('@')[0]);
      await clock(NINE);
      await look();
      expect(to()).toEqual(['meera']);
      await clock(at('12-01T08:59:00'));
      await look();
      expect(to()).toEqual(['meera']);
      await clock(at('12-01T09:00:00'));
      await look();
      expect(to()).toEqual(['meera', 'nadia']);
      await clock(at('12-01T14:00:00'));
      await look();
      expect(to()).toEqual(['meera', 'nadia', 'owen']);
    });
  });

  it('is held until somebody at the agency approves it, and then goes at once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, look, row, clock, sent, printed } = await start(tx, { hold: true });
      expect(await look()).toMatchObject({ filed: 1, made: 1 });
      expect(await row()).toMatchObject({ state: 'held', pdf_state: 'none' });
      await clock(at('12-01T05:00:00'));
      expect(await look()).toEqual(NOTHING);
      expect([sent, printed]).toEqual([[], []]);
      const { id } = await row();
      await asUser(tx, priya, (as) => as`select public.approve_report(${id as string})`);
      await clock(at('12-01T05:01:00'));
      await look();
      await look();
      expect(printed).toHaveLength(1);
      expect(sent).toHaveLength(1);
    });
  });

  it('stays what it was when new answers come in (F6-03)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, row, clock } = await start(tx);
      await look();
      const before = await row();
      const [late] = await tx<{ id: string }[]>`
        select id from public.prompts where project_id = ${project.projectId} and not is_branded limit 1`;
      await fillCheck(tx, project, {
        promptId: late!.id,
        at: '2026-11-30T06:00:00Z',
        runs: everyRun(() => ({})),
      });
      await computeMetricWeek(tx, project.projectId, '2026-11-30', NINE);
      await tx`update public.workspace_branding set display_name = 'Another name' where workspace_id = ${project.workspaceId}`;
      await clock(new Date(SEVEN.getTime() + 5 * MINUTE_MS));
      await look();
      const after = await row();
      expect(after.report).toEqual(before.report);
      expect(after.branding).toEqual(before.branding);
    });
  });
});

describe('the summary a model writes (F6-08, F6-09)', () => {
  it('stands when its numbers and phrases are the report’s, and is metered', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const writer = new Writer([fromFacts]);
      const { look, report, row, project } = await start(tx, { writer });
      await look();
      const { summary } = await report();
      expect(summary).toMatchObject({ by: 'model', instead: null });
      expect(summary.sentences).toHaveLength(3);
      expect(writer.asked).toHaveLength(1);
      // Only numbers and words of the report, and nothing that says whose report it is (SP-33).
      expect(writer.asked[0]!.input).not.toMatch(/northlight|corvana\.example|https?:/i);
      const metered = await tx<{ kind: string; cost: number; source: string }[]>`
        select kind, cost_micros::int as cost, source from public.usage_events
        where project_id = ${project.projectId}`;
      expect(metered).toEqual([
        {
          kind: 'llm_call',
          cost: 6_700,
          source: `llm_call:report:${(await row()).id as string}:${SEVEN.getTime()}:0`,
        },
      ]);
    });
  });

  it('gives way to our own sentences when it invents a number', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const writer = new Writer([
        (facts) => ({
          sentences: [...fromFacts(facts).sentences.slice(0, 2), 'Corvana’s share of voice is up by 777%.'],
        }),
      ]);
      const { look, report, log } = await start(tx, { writer });
      expect(await look()).toMatchObject({ made: 1 });
      const { summary } = await report();
      expect(summary).toMatchObject({ by: 'template', instead: 'number' });
      expect(summary.sentences.join(' ')).not.toContain('777');
      expect(log.join('\n')).toContain('(number)');
      // The log says which check failed, and never what was written.
      expect(log.join('\n')).not.toContain('777');
      expect(writer.asked).toHaveLength(1);
    });
  });

  it(
    'gives way when it is no list of sentences, or when there is no model to ask',
    async () => {
      for (const [replies, instead, calls] of [
        [[() => ({ text: 'Well.' }), () => 'Well.'], 'form', 2],
        [[new Error('overloaded')], 'no_model', 0],
        [[], 'no_model', 0],
      ] as const)
        await inRolledBackTransaction(sql, async (tx) => {
          const writer = replies.length > 0 ? new Writer([...replies]) : undefined;
          const { look, report, project } = await start(tx, { writer });
          await look();
          expect((await report()).summary).toMatchObject({ by: 'template', instead });
          const metered = await tx`select 1 from public.usage_events where project_id = ${project.projectId}`;
          expect(metered).toHaveLength(calls);
        });
    },
    LONG_MS,
  );
});

describe('a report that cannot be made', () => {
  it('says why, and is not tried again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, row } = await start(tx);
      await tx`delete from public.checks where project_id = ${project.projectId}`;
      expect(await look()).toMatchObject({ filed: 1, made: 0 });
      expect(await row()).toMatchObject({ state: 'failed', failure: 'no_answers', token: null });
      expect(await look()).toMatchObject({ filed: 0, made: 0 });
    });
  });

  it('is tried three times when something goes wrong, and Sentry hears of each', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, row, clock } = await start(tx, { broken: true });
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect((await row())?.state, `before attempt ${attempt}`).not.toBe('failed');
        await clock(new Date(SEVEN.getTime() + (attempt - 1) * 5 * MINUTE_MS));
        await expect(look()).rejects.toThrow('something is broken');
        // Its claim holds for five minutes, so it is not asked for again and again.
        await clock(new Date(SEVEN.getTime() + (attempt - 1) * 5 * MINUTE_MS + MINUTE_MS));
        expect(await look()).toMatchObject({ made: 0 });
      }
      expect(await row()).toMatchObject({ state: 'failed', failure: 'went_wrong', attempts: 3 });
    });
  });
});

describe('the PDF', () => {
  it('is printed again after a comment, and an email that is due waits for it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, look, row, clock, sent, printed } = await start(tx);
      await look();
      await clock(new Date(SEVEN.getTime() + MINUTE_MS));
      await look();
      expect(printed).toHaveLength(1);
      const { id } = await row();
      await asUser(
        tx,
        priya,
        (as) =>
          as`select public.comment_report(${id as string}, 'share_of_voice', 'Our listing went live on the 14th.')`,
      );
      await clock(NINE);
      await look();
      await look();
      expect(printed).toHaveLength(2);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.message.attachments).toHaveLength(1);
    });
  });

  it(
    'is done without when it cannot be printed: the link goes alone',
    async () => {
      for (const print of [null, () => Promise.reject(new Error('the PDF service answered HTTP 502'))])
        await inRolledBackTransaction(sql, async (tx) => {
          const { look, row, clock, sent, deliveries } = await start(tx, { print });
          const quietly = () => look().catch(() => null);
          for (let minutes = 0; minutes <= 6; minutes += 2) {
            await clock(new Date(SEVEN.getTime() + minutes * MINUTE_MS));
            await quietly();
          }
          expect(await row()).toMatchObject({ pdf_state: 'failed' });
          await clock(NINE);
          expect(await look()).toMatchObject({ sent: 1 });
          expect(sent[0]!.message.attachments).toBeUndefined();
          expect(sent[0]!.message.text).not.toContain('attached');
          expect(await deliveries()).toMatchObject([{ state: 'sent', with_pdf: false }]);
        });
    },
    LONG_MS,
  );

  it('is waited for when storage does not hand it over, but not for ever', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, row, clock, sent, store } = await start(tx);
      await look();
      await clock(new Date(SEVEN.getTime() + MINUTE_MS));
      await look();
      await store.deleteFile((await row()).pdf_key as string);
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await clock(new Date(NINE.getTime() + attempt * 2 * MINUTE_MS));
        await expect(look()).rejects.toThrow('not in storage');
      }
      expect(sent).toEqual([]);
      await clock(new Date(NINE.getTime() + 4 * MINUTE_MS));
      expect(await look()).toMatchObject({ sent: 1 });
      expect(sent[0]!.message.attachments).toBeUndefined();
    });
  });
});

describe('an email that does not go', () => {
  /** A made and printed report whose email is due now. */
  const due = async (tx: Tx, world: World) => {
    const made = await start(tx, world);
    await made.look();
    await made.clock(new Date(SEVEN.getTime() + MINUTE_MS));
    await made.look();
    await made.clock(NINE);
    return made;
  };

  it('is tried again under the same key while the mail service is away', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, clock, sent, deliveries } = await due(tx, { answers: [refusal({})] });
      await expect(look()).rejects.toThrow('HTTP 503');
      // The service is left alone for a while.
      await clock(new Date(NINE.getTime() + 30_000));
      expect(await look()).toMatchObject({ sent: 0 });
      await clock(new Date(NINE.getTime() + 2 * MINUTE_MS));
      expect(await look()).toMatchObject({ sent: 1 });
      expect(sent).toHaveLength(2);
      expect(sent[1]!.key).toBe(sent[0]!.key);
      expect(await deliveries()).toMatchObject([{ state: 'sent', attempts: 2 }]);
    });
  });

  it('is given up after a day of trying, with the others that waited as long', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const away = Array.from({ length: 12 }, () => refusal({ reason: 'setup', status: 403 }));
      const { look, clock, deliveries } = await due(tx, {
        answers: away,
        readers: { Meera: 'Asia/Kolkata', Aditya: 'Asia/Kolkata' },
      });
      const states = async () => (await deliveries()).map((each) => each.state);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await clock(new Date(NINE.getTime() + attempt * 15 * MINUTE_MS));
        await expect(look()).rejects.toThrow('HTTP 403');
      }
      expect(await states()).toEqual(['due', 'due']);
      await clock(new Date(NINE.getTime() + DAY_MS));
      await expect(look()).rejects.toThrow('HTTP 403');
      expect(await deliveries()).toMatchObject([
        { state: 'failed', failure: NOT_SENT.gave_up },
        { state: 'failed', failure: NOT_SENT.gave_up },
      ]);
    });
  });

  it('says so when it was refused, and the others still go', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, deliveries } = await due(tx, {
        answers: [refusal({ reason: 'refused', status: 422, code: 'validation_error' })],
        readers: { Meera: 'Asia/Kolkata', Aditya: 'Asia/Kolkata' },
      });
      expect(await look()).toMatchObject({ sent: 1 });
      expect((await deliveries()).map((each) => each.state).sort()).toEqual(['failed', 'sent']);
      expect((await deliveries()).find((each) => each.state === 'failed')).toMatchObject({
        failure: NOT_SENT.refused,
      });
    });
  });

  it('says so on a deployment that cannot send any', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { look, deliveries } = await due(tx, { mail: false });
      expect(await look()).toMatchObject({ sent: 0 });
      expect(await deliveries()).toMatchObject([{ state: 'failed', failure: NOT_SENT.no_email }]);
    });
  });

  it('is called off when its project is archived before 9:00 (F6-12)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, sent, deliveries } = await due(tx, {});
      await tx`update public.projects set status = 'archived' where id = ${project.projectId}`;
      expect(await look()).toMatchObject({ sent: 0 });
      expect(sent).toEqual([]);
      expect(await deliveries()).toMatchObject([{ state: 'cancelled' }]);
    });
  });
});

describe('a weekly summary', () => {
  it('goes out on Monday as a link alone, on the week that ended the day before', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, clock, report, row, sent, printed } = await start(tx);
      await tx`
        insert into public.report_schedules (workspace_id, project_id, kind, enabled, send_on, hold, since)
        values (${project.workspaceId}, ${project.projectId}, 'weekly', true, 'monday', false,
                ${at('11-27T00:00:00')})`;
      await tx`update public.report_schedules set enabled = false where kind = 'monthly'`;
      const monday = at('11-30T01:30:00');
      await clock(monday);
      expect(await look()).toMatchObject({ filed: 1, made: 1 });
      expect(await report()).toMatchObject({
        kind: 'weekly',
        title: 'Weekly summary · week of 23 Nov',
        from: '2026-11-23',
        to: '2026-11-30',
        soFar: false,
      });
      expect(await row()).toMatchObject({ state: 'released', pdf_state: 'none' });
      await clock(at('11-30T03:30:00'));
      expect(await look()).toMatchObject({ sent: 1, printed: 0 });
      expect(printed).toEqual([]);
      expect(sent[0]!.message).toMatchObject({
        subject: 'Your AI visibility summary for Corvana CRM: week of 23 Nov',
      });
      expect(sent[0]!.message.attachments).toBeUndefined();
    });
  });
});

describe('a report a person asks for', () => {
  it('shows the month so far, and waits for approval whatever the schedule says', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, clock, report, row, deliveries } = await start(tx);
      await clock(at('11-28T09:00:00'));
      await tx`
        insert into public.client_reports (workspace_id, project_id, kind, period_from, period_to, trigger, hold,
                                           created_at)
        values (${project.workspaceId}, ${project.projectId}, 'monthly', '2026-11-01', '2026-12-01', 'person', true,
                ${at('11-28T09:00:00')})`;
      expect(await look()).toMatchObject({ filed: 0, made: 1 });
      expect(await report()).toMatchObject({ soFar: true });
      expect(await row()).toMatchObject({ state: 'held', trigger: 'person' });
      expect(await deliveries()).toEqual([]);

      // On the 1st it becomes the schedule's, made afresh of the whole month.
      const { id, token } = await row();
      await clock(SEVEN);
      expect(await look()).toMatchObject({ filed: 1, made: 1 });
      expect(await row()).toMatchObject({ id, token, state: 'released', trigger: 'schedule' });
      expect(await report()).toMatchObject({ soFar: false });
    });
  });
});

describe('a plan with our branding (F6-15)', () => {
  it('reports in our name, under the path of its workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, look, clock, row, sent, priya } = await start(tx);
      await tx`
        update public.workspaces set plan_id = 'trial', plan_started_at = now(), plan_ends_at = now() + interval '7 days'
        where id = ${project.workspaceId}`;
      await look();
      expect(readReportBranding((await row()).branding)).toMatchObject({
        owner: 'ours',
        name: 'CiteQuotient',
        sender: 'CiteQuotient',
      });
      expect(await row()).toMatchObject({ agency_path: 'northlight-digital' });
      await clock(new Date(SEVEN.getTime() + MINUTE_MS));
      await look();
      await clock(NINE);
      await look();
      expect(sent[0]!.message).toMatchObject({
        fromName: 'CiteQuotient',
        replyTo: 'hello@northlight.example',
      });
      expect(priya.email).toBeTruthy();
    });
  });
});
