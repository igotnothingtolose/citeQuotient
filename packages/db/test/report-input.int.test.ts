import { liveViewPath, periodHolding, weekKey, type StoredBrand } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { computeMetricWeek, reportSource, weekAllIn } from '../src/pipeline';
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
} from './support';

// What a client report is made from, read back out of the database (step 13; F6-03, F6-05, SP-34). Every
// test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOVEMBER = periodHolding('monthly', '2026-11-15');
const NOW = new Date('2026-12-01T01:30:00Z');

async function start(tx: Tx) {
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const rows = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const project = { workspaceId: ws.id, projectId: rows.projectId };
  const client = { brand_id: rows.clientBrandId, name: 'Corvana', role: 'client' } as const;
  const rival = { brand_id: rows.rivalBrandId, name: 'PipeLoop', role: 'rival' } as const;
  const check = (
    day: string,
    runs: readonly FilledRun[],
    options: { promptId?: string; open?: boolean } = {},
  ) =>
    fillCheck(tx, project, {
      promptId: options.promptId ?? rows.promptId,
      at: `2026-${day}T06:00:00Z`,
      runs,
      open: options.open,
    });
  /** The metric rows of the weeks these days are in, as the metrics job leaves them. */
  const compute = async (...days: string[]) => {
    for (const week of [...new Set(days.map((day) => weekKey(new Date(`2026-${day}T00:00:00Z`))))].sort())
      await computeMetricWeek(tx, project.projectId, week, NOW);
  };
  const read = (period = NOVEMBER) =>
    reportSource(tx, { projectId: project.projectId, clientId: client.brand_id, period, weeks: 12 }).then(
      (source) => source!,
    );
  return { priya, project, promptId: rows.promptId, client, rival, check, compute, read };
}

describe('the answers of a month and the one before', () => {
  it('come back whole: what each names, in which place and tone, and what it cites', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { client, rival, check, read, promptId } = await start(tx);
      const stranger = {
        brand_id: null,
        name: 'Tallyhook',
        role: 'unknown',
        phrases: ['a newcomer'],
      } as unknown as StoredBrand;
      const own = webCitation('https://corvana.com/pricing', { class: 'own', title: 'Pricing' });
      const { linkIds } = await check('11-05', [
        {
          engine: 'chatgpt',
          run: 1,
          names: [{ ...rival, sentiment: 'positive', phrases: ['easy to set up'] }, client, stranger],
          cites: [webCitation('https://crmreview.example/best'), own, own],
        },
        { engine: 'chatgpt', run: 2, names: [{ ...client, sentiment: 'negative' }] },
        { engine: 'gemini', run: 1, cites: [webCitation('https://other.example/a')] },
      ]);
      const { checks, before } = await read();
      expect(before).toEqual([]);
      expect(checks).toHaveLength(1);
      const [found] = checks;
      expect(found).toMatchObject({
        prompt_id: promptId,
        checked_on: '2026-11-05',
        daily: false,
        branded: false,
      });
      expect(found!.answers.map((run) => [run.engine, run.run, run.link_id, run.model_label])).toEqual([
        ['chatgpt', 1, linkIds[0], 'gpt-6'],
        ['chatgpt', 2, linkIds[1], 'gpt-6'],
        ['gemini', 1, linkIds[2], 'gemini-3-pro'],
      ]);
      const [first, second, third] = found!.answers;
      expect(first).toMatchObject({ prompt_id: promptId, status: 'ok', extraction: { status: 'complete' } });
      expect(first!.extraction!.brands).toMatchObject([
        { ...rival, position: 1, sentiment: 'positive', phrases: ['easy to set up'] },
        { ...client, position: 2, sentiment: null, phrases: [] },
        // Its phrases are nobody's a report speaks of.
        { name: 'Tallyhook', role: 'unknown', position: 3, phrases: [] },
      ]);
      // A page that is cited twice counts twice; of a stranger's page only that it was cited.
      expect(first!.extraction!.citations).toHaveLength(3);
      const [page, again] = first!.extraction!.citations.filter((citation) => citation.class === 'own');
      expect(page).toMatchObject({
        url: 'https://corvana.com/pricing',
        host: 'corvana.com',
        title: 'Pricing',
        kind: 'website',
      });
      expect(again).toMatchObject({ url: 'https://corvana.com/pricing' });
      expect(first!.extraction!.citations.map((citation) => citation.class).sort()).toEqual([
        'own',
        'own',
        'third_party',
      ]);
      expect(second!.extraction!.brands).toMatchObject([{ ...client, position: 1, sentiment: 'negative' }]);
      expect(third!.extraction).toMatchObject({ brands: [], citations: [{ class: 'third_party' }] });
    });
  });

  it('say which runs brought no answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, read } = await start(tx);
      const { linkIds } = await check(
        '11-05',
        everyRun(() => ({})),
      );
      await tx`update public.answer_links set answer_id = null, answered_at = null where id = ${linkIds[0]!}`;
      const { checks } = await read();
      expect(checks[0]!.answers).toHaveLength(12);
      expect(checks[0]!.answers[0]).toMatchObject({
        link_id: null,
        status: null,
        model_label: null,
        extraction: null,
        claims: [],
      });
      expect(checks[0]!.answers[1]!.link_id).toBe(linkIds[1]);
    });
  });

  it('are the closed checks of each month, under the question as it is asked now', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, promptId, check, read } = await start(tx);
      const runs: FilledRun[] = [{ engine: 'chatgpt', run: 1 }];
      await check('09-30', runs);
      await check('10-01', runs);
      await check('10-29', runs);
      const [edited] = await asUser(
        tx,
        priya,
        (as) => as<{ id: string }[]>`
          select id from public.edit_prompt_text(${promptId}, 'best crm for a small shop in india', false)`,
      );
      const now = edited!.id;
      await check('11-05', runs, { promptId: now });
      await check('11-30', runs, { promptId: now, open: true });
      await check('12-01', runs, { promptId: now });
      const { checks, before, questions } = await read();
      expect(before.map((each) => [each.checked_on, each.prompt_id])).toEqual([
        ['2026-10-01', now],
        ['2026-10-29', now],
      ]);
      expect(checks.map((each) => [each.checked_on, each.prompt_id])).toEqual([['2026-11-05', now]]);
      expect(questions).toHaveLength(2);
      expect(new Set(questions.map((each) => each.text))).toEqual(
        new Set(['best crm for a small shop in india']),
      );
      expect(questions.map((each) => each.id).sort()).toEqual([now, promptId].sort());
    });
  });

  it('bring what they say of the client where the question names it, and nowhere else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, read } = await start(tx);
      const claim = { fact_field: 'price', claimed_value: '₹499', contradicts: true, quote: 'from ₹499' };
      const branded = await fillPrompt(tx, project, 'is corvana any good', { branded: true });
      const runs: FilledRun[] = [
        { engine: 'chatgpt', run: 1, claims: [claim] },
        { engine: 'gemini', run: 1 },
      ];
      await check('11-05', runs);
      await check('11-06', runs, { promptId: branded });
      const { checks } = await read();
      // The mark is the check's own, whatever the question's is now (S08-03).
      expect(checks.map((each) => each.branded)).toEqual([false, true]);
      expect(checks[0]!.answers.map((run) => run.claims)).toEqual([[], []]);
      expect(checks[1]!.answers.map((run) => run.claims)).toEqual([[claim], []]);
    });
  });
});

describe('the metric layer’s rows (SP-34)', () => {
  it('are the headline of each week of the trend, and each question’s last cells in both months', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { client, check, compute, read, promptId } = await start(tx);
      const named = everyRun(() => ({ names: [client] }));
      const absent = everyRun(() => ({}));
      const days = ['08-27', '09-10', '10-08', '10-29', '11-05', '11-26'];
      for (const day of days) await check(day, day === '11-26' ? absent : named);
      await compute(...days);
      const { rows, checkedOn } = await read();
      const weeks = (metric: string) =>
        rows.filter((row) => row.metric === metric && row.grain === 'week').map((row) => row.week);
      // Twelve weeks before 1 December begin in the week of 7 September.
      expect(weeks('mention_rate')).toEqual([
        '2026-09-07',
        '2026-10-05',
        '2026-10-26',
        '2026-11-02',
        '2026-11-23',
      ]);
      for (const metric of ['share_of_voice', 'average_position', 'citation_rate'])
        expect(weeks(metric)).toHaveLength(5);
      const headline = rows.filter((row) => row.metric === 'mention_rate' && row.grain === 'week');
      expect(headline.every((row) => row.engine === null && row.brand_id === client.brand_id)).toBe(true);
      expect(checkedOn).toEqual(
        new Map([
          ['2026-09-07', '2026-09-10'],
          ['2026-10-05', '2026-10-08'],
          ['2026-10-26', '2026-10-29'],
          ['2026-11-02', '2026-11-05'],
          ['2026-11-23', '2026-11-26'],
        ]),
      );
      const cells = rows.filter((row) => row.metric === 'cell');
      expect(new Set(cells.map((row) => row.checked_on))).toEqual(new Set(['2026-10-29', '2026-11-26']));
      expect(cells.every((row) => row.prompt_id === promptId)).toBe(true);
    });
  });

  it('leave out the questions that name the client, but for what a chart marks', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, client, check, compute, read } = await start(tx);
      const branded = await fillPrompt(tx, project, 'is corvana any good', { branded: true });
      await check(
        '11-06',
        everyRun(() => ({ names: [client] })),
        { promptId: branded },
      );
      await compute('11-06');
      const { rows, checkedOn } = await read();
      expect(rows.filter((row) => row.branded)).toEqual([]);
      expect(rows.filter((row) => row.metric === 'cell')).toEqual([]);
      expect(checkedOn).toEqual(new Map());
    });
  });

  it('of a weekly summary come without a single answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { client, check, compute, read } = await start(tx);
      const named = everyRun(() => ({ names: [client] }));
      await check('11-19', named);
      await check('11-26', named);
      await compute('11-19', '11-26');
      const week = await read(periodHolding('weekly', '2026-11-26'));
      expect([week.checks, week.before]).toEqual([[], []]);
      expect(new Set(week.rows.filter((row) => row.metric === 'cell').map((row) => row.checked_on))).toEqual(
        new Set(['2026-11-19', '2026-11-26']),
      );
      expect(week.allIn).toBe(true);
    });
  });
});

describe('the rest of a report', () => {
  it('is the project, its rivals, its actions with who has them, and its live view', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project, promptId, rival, read } = await start(tx);
      expect(await read()).toMatchObject({
        name: 'Corvana CRM',
        market: 'IN',
        rivals: [{ id: rival.brand_id, name: 'PipeLoop' }],
        fixes: [],
        liveView: null,
      });

      const branded = await fillPrompt(tx, project, 'is corvana any good', { branded: true });
      await tx`
        update auth.users set raw_user_meta_data = '{"full_name": " Priya Nair "}' where id = ${priya.id}`;
      const fix = async (over: Record<string, unknown>) => {
        const [row] = await tx<{ id: string }[]>`
          insert into public.fixes ${tx({
            workspace_id: project.workspaceId,
            project_id: project.projectId,
            type: 'get_listed',
            title: 'Get listed',
            ...over,
          })} returning id`;
        return row!.id;
      };
      const listing = await fix({
        owner_role: 'SEO lead',
        owner_id: priya.id,
        status: 'done',
        done_at: new Date('2026-10-14T09:00:00Z'),
        due_on: '2026-10-20',
        evidence: tx.json({ version: 1 }),
        created_at: new Date('2026-10-01T00:00:00Z'),
      });
      await fix({ title: 'Add an FAQ', owner_id: priya.id, created_at: new Date('2026-10-02T00:00:00Z') });
      await fix({ title: 'Fix the price', created_at: new Date('2026-10-03T00:00:00Z') });
      for (const id of [promptId, branded])
        await tx`
          insert into public.fix_targets (fix_id, prompt_id, project_id, workspace_id)
          values (${listing}, ${id}, ${project.projectId}, ${project.workspaceId})`;
      const [view] = await asUser(
        tx,
        priya,
        (as) => as<{ id: string }[]>`
          select public.issue_view_link(${project.projectId}, 'northlight-digital') as id`,
      );
      const [link] = await tx<{ token: string }[]>`
        select token from public.client_links where id = ${view!.id}`;
      const { fixes, liveView } = await read();
      expect(fixes).toEqual([
        {
          title: 'Get listed',
          status: 'done',
          // The role it was given to, before the person it is linked to.
          owner: 'SEO lead',
          due_on: '2026-10-20',
          done_at: '2026-10-14T09:00:00.000Z',
          won_at: null,
          // The question that names the client is none of a report's (F2-04).
          questions: 1,
          evidence: { version: 1 },
        },
        {
          title: 'Add an FAQ',
          status: 'todo',
          owner: 'Priya Nair',
          due_on: null,
          done_at: null,
          won_at: null,
          questions: 0,
          evidence: null,
        },
        expect.objectContaining({ title: 'Fix the price', owner: null }) as unknown,
      ]);
      expect(liveView).toBe(liveViewPath('northlight-digital', link!.token));
    });
  });

  it('is nothing for a project that is gone', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, client } = await start(tx);
      await tx`delete from public.projects where id = ${project.projectId}`;
      expect(
        await reportSource(tx, {
          projectId: project.projectId,
          clientId: client.brand_id,
          period: NOVEMBER,
          weeks: 12,
        }),
      ).toBeNull();
    });
  });
});

describe('a week whose checks are all in', () => {
  it('has some, none open, and no question whose turn is to come', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project, promptId, check } = await start(tx);
      const week = periodHolding('weekly', '2026-11-26');
      const allIn = () => weekAllIn(tx, project.projectId, week).then((answer) => answer.allIn);
      const runs: FilledRun[] = [{ engine: 'chatgpt', run: 1 }];
      expect(await allIn()).toBe(false);
      await check('11-24', runs);
      expect(await allIn()).toBe(true);

      // Added this week, it may have come too late for its turn; there from before, it has it to come.
      const add = async (text: string, created: string) => {
        const [row] = await tx<{ id: string }[]>`
          insert into public.prompts (workspace_id, project_id, text, intent, language, country, created_at)
          values (${project.workspaceId}, ${project.projectId}, ${text}, 'discovery', 'en', 'IN',
                  ${`2026-${created}T00:00:00Z`})
          returning id`;
        return row!.id;
      };
      await add('which crm suits a school', '11-25');
      expect(await allIn()).toBe(true);
      const older = await add('which crm suits a clinic', '11-02');
      expect(await allIn()).toBe(false);
      const { checkId } = await check('11-28', runs, { promptId: older, open: true });
      expect(await allIn()).toBe(false);
      await tx`
        update public.checks set status = 'complete', closed_at = '2026-11-28T07:00:00Z' where id = ${checkId}`;
      expect(await weekAllIn(tx, project.projectId, week)).toMatchObject({ allIn: true });

      // An edit after its check does not make a question wait for another turn.
      await asUser(
        tx,
        priya,
        (as) => as`select public.edit_prompt_text(${promptId}, 'best crm for a small shop in india', false)`,
      );
      expect(await allIn()).toBe(true);
      await asUser(tx, priya, (as) => as`update public.prompts set schedule = 'daily' where id = ${older}`);
      expect(await allIn()).toBe(false);
    });
  });
});
