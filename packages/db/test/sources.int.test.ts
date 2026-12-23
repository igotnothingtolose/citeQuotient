import type { Engine, StoredBrand } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  SOURCES_REST_MS,
  computeMetricWeek,
  computeSources,
  measureFixes,
  requestMetricWeeks,
  sourceRuns,
  sourcesDue,
} from '../src/pipeline';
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

// What step 12 counts from the stored answers (sections 4.1, 4.3 and 4.7; F5-01 to F5-03, F5-06,
// F5-11, F5-12): the sites and pages the answers of 30 days cite, which projects are due to be counted
// again, and a fix's before and after. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const NOW = new Date('2026-12-05T10:00:00Z');
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const after = (from: Date, ms: number) => new Date(from.getTime() + ms);

async function customer(tx: Tx) {
  const user = await createUser(tx, 'alice');
  const ws = await createWorkspace(tx, user, 'agency', 'Northlight Digital');
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  const project = { workspaceId: ws.id, projectId: rows.projectId };
  type Named = Pick<StoredBrand, 'brand_id' | 'name' | 'role'>;
  const corvana: Named = { brand_id: rows.clientBrandId, name: 'Corvana', role: 'client' };
  const pipeloop: Named = { brand_id: rows.rivalBrandId, name: 'PipeLoop', role: 'rival' };
  const ledgerly: Named = { brand_id: null, name: 'Ledgerly', role: 'unknown' };
  return { user, ws, rows, project, corvana, pipeloop, ledgerly };
}
type Customer = Awaited<ReturnType<typeof customer>>;

/** The weeks that wait, computed as the metrics job computes them. */
async function settleMetrics(tx: Tx, c: Customer, now: Date): Promise<void> {
  const weeks = await tx<{ week: string }[]>`
    select distinct to_char(week, 'YYYY-MM-DD') as week from public.metric_requests
    where project_id = ${c.rows.projectId} and finished_at is null`;
  for (const { week } of weeks) await computeMetricWeek(tx, c.rows.projectId, week, now);
  await tx`
    update public.metric_requests set started_at = ${now.toISOString()}::timestamptz,
                                      finished_at = ${now.toISOString()}::timestamptz
    where project_id = ${c.rows.projectId} and finished_at is null`;
}

const withoutQuery = (url: string): string => url.split('?')[0] ?? url;
const LIST = 'https://bestcrmguide.in/top-10';

/**
 * Two questions, five weeks: a rival wins the first and the client the second. A list on
 * bestcrmguide.in feeds both and never names the client; startupstack.in always does.
 */
async function answered(tx: Tx, c: Customer) {
  const own = { class: 'own', brand_id: c.rows.clientBrandId } as const;
  const lost = c.rows.promptId;
  const won = await fillPrompt(tx, c.project, 'crm with whatsapp follow-ups');
  const branded = await fillPrompt(tx, c.project, 'is corvana any good', { branded: true });
  const first = await fillCheck(tx, c.project, {
    promptId: lost,
    at: '2026-11-10T06:00:00Z',
    runs: everyRun((engine, run) => ({
      names: [c.pipeloop],
      cites: [
        ...(engine === 'chatgpt'
          ? [webCitation(LIST, { title: 'Top 10 CRM tools for Indian SMEs', subtype: 'review_site' })]
          : []),
        ...(engine === 'ai_overview' && run === 1 ? [webCitation(`${LIST}?ref=aio`)] : []),
        ...(engine === 'gemini' && run < 3 ? [webCitation('https://crmratings.in/crm')] : []),
        ...(engine === 'chatgpt' && run === 1 ? [webCitation('https://corvana.com/pricing', own)] : []),
        ...(engine === 'ai_mode' && run === 1
          ? [webCitation('https://pipeloop.com/', { class: 'rival', brand_id: c.rows.rivalBrandId })]
          : []),
      ],
    })),
  });
  const second = await fillCheck(tx, c.project, {
    promptId: won,
    at: '2026-11-24T06:00:00Z',
    runs: everyRun((engine, run) => {
      const nobody = engine === 'ai_overview' && run === 3;
      return {
        names: nobody ? [] : [c.corvana, ...(engine === 'gemini' && run < 3 ? [c.ledgerly] : [])],
        cites: [
          ...(nobody ? [webCitation(LIST)] : []),
          ...(engine === 'chatgpt' ? [webCitation('https://startupstack.in/tools')] : []),
          ...(engine === 'gemini' && run < 3 ? [webCitation('https://crmratings.in/crm')] : []),
          ...(engine === 'chatgpt' && run < 3 ? [webCitation('https://corvana.com/pricing', own)] : []),
          ...(engine === 'ai_mode' && run < 3 ? [webCitation('https://rare.example/list')] : []),
        ],
      };
    }),
  });
  // The 30 days before, and answers that never count: branded, still open, older.
  await fillCheck(tx, c.project, {
    promptId: lost,
    at: '2026-10-20T06:00:00Z',
    runs: everyRun((engine, run) => ({
      names: [c.pipeloop],
      cites: engine === 'chatgpt' && run === 1 ? [webCitation('https://corvana.com/pricing', own)] : [],
    })),
  });
  const everywhere = everyRun(() => ({ names: [c.pipeloop], cites: [webCitation(LIST)] }));
  await fillCheck(tx, c.project, { promptId: branded, at: '2026-11-24T06:00:00Z', runs: everywhere });
  await fillCheck(tx, c.project, {
    promptId: lost,
    at: '2026-12-01T06:00:00Z',
    runs: everywhere,
    open: true,
  });
  await fillCheck(tx, c.project, { promptId: lost, at: '2026-10-01T06:00:00Z', runs: everywhere });
  await settleMetrics(tx, c, NOW);
  return { lost, won, first, second };
}

const sitesOf = (tx: Tx, c: Customer) =>
  tx<{ site: string; answers: number; naming: number }[]>`
    select site, answers, naming from public.cited_sites where project_id = ${c.rows.projectId}
    order by answers desc, site`;

const pagesOf = (tx: Tx, c: Customer) =>
  tx<{ page_key: string; answers: number; previous_answers: number | null; score: number }[]>`
    select page_key, answers, previous_answers, score from public.source_pages where project_id = ${c.rows.projectId}
    order by score desc, answers desc, page_key`;

describe('what the answers of 30 days cite (F5-01 to F5-03, F5-06)', () => {
  it('counts sites and pages over closed, non-branded checks, and says which questions are lost', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const { lost, won, first, second } = await answered(tx, c);
      expect(await computeSources(tx, c.rows.projectId, NOW, withoutQuery)).toEqual({
        answers: 24,
        sites: 6,
        pages: 5,
      });

      const [snapshot] = await tx`
        select to_char(window_from, 'YYYY-MM-DD') as from, to_char(window_to, 'YYYY-MM-DD') as to, answers,
               previous_answers, basis, other_brands
        from public.source_snapshots where project_id = ${c.rows.projectId}`;
      expect(snapshot).toMatchObject({
        from: '2026-11-06',
        to: '2026-12-06',
        answers: 24,
        previous_answers: 12,
        basis: { n_valid: 24 },
        other_brands: ['Ledgerly'],
      });
      expect([...(await sitesOf(tx, c))]).toEqual([
        { site: 'bestcrmguide.in', answers: 5, naming: 0 },
        { site: 'crmratings.in', answers: 4, naming: 2 },
        { site: 'corvana.com', answers: 3, naming: 2 },
        { site: 'startupstack.in', answers: 3, naming: 3 },
        { site: 'rare.example', answers: 2, naming: 2 },
        { site: 'pipeloop.com', answers: 1, naming: 0 },
      ]);
      // S(u): 4 citations by a lost question count twice, 1 by a won one once.
      expect([...(await pagesOf(tx, c))]).toEqual([
        { page_key: LIST, answers: 5, previous_answers: null, score: 9 },
        { page_key: 'https://crmratings.in/crm', answers: 4, previous_answers: null, score: 6 },
        { page_key: 'https://startupstack.in/tools', answers: 3, previous_answers: null, score: 3 },
        { page_key: 'https://rare.example/list', answers: 2, previous_answers: null, score: 2 },
        { page_key: 'https://corvana.com/pricing', answers: 3, previous_answers: 1, score: 0 },
      ]);

      // The client's page is cited 3 times against 1, on too few answers for a verdict (DR-02).
      const verdictOf = async (key: string) =>
        (
          await tx<{ change_verdict: string | null }[]>`
            select change_verdict from public.source_pages
            where project_id = ${c.rows.projectId} and page_key = ${key}`
        )[0]?.change_verdict;
      expect(await verdictOf('https://corvana.com/pricing')).toBe('too_early_to_tell');
      expect(await verdictOf(LIST)).toBeNull();

      // Behind the count of the list page: its questions, engines and the answers themselves.
      const [page] = await tx<
        { title: string; prompt_ids: string[]; engines: Engine[]; link_ids: string[] }[]
      >`
        select title, prompt_ids, engines::text[] as engines, link_ids from public.source_pages
        where project_id = ${c.rows.projectId} and page_key = ${LIST}`;
      expect(page!.title).toBe('Top 10 CRM tools for Indian SMEs');
      expect(new Set(page!.prompt_ids)).toEqual(new Set([lost, won]));
      expect(page!.engines).toEqual(['chatgpt', 'ai_overview']);
      expect(new Set(page!.link_ids)).toEqual(
        // Chatgpt's three runs and the first of the AI Overview's; then the AI Overview's last.
        new Set([...first.linkIds.slice(0, 3), first.linkIds[6], second.linkIds[8]]),
      );

      // Members read the counts with their own session (SP-05).
      const read = await asUser(
        tx,
        c.user,
        (me) => me`select site from public.cited_sites where project_id = ${c.rows.projectId}`,
      );
      expect(read).toHaveLength(6);
    });
  });

  it('writes nothing over counts that have not changed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await answered(tx, c);
      const versions = () => tx<{ at: string }[]>`
        select ctid::text as at from public.cited_sites where project_id = ${c.rows.projectId}
        union all select ctid::text from public.source_pages where project_id = ${c.rows.projectId} order by 1`;
      await computeSources(tx, c.rows.projectId, NOW, withoutQuery);
      const before = [...(await versions())];
      await computeSources(tx, c.rows.projectId, after(NOW, HOUR_MS), withoutQuery);
      expect([...(await versions())]).toEqual(before);
    });
  });

  it('counts an edited question’s answers as that question’s', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const { lost, won } = await answered(tx, c);
      await asUser(
        tx,
        c.user,
        (me) => me`select public.edit_prompt_text(${lost}, 'top crm for a small shop', false)`,
      );
      const [edited] = await tx<
        { id: string }[]
      >`select id from public.prompts where supersedes_id = ${lost}`;
      await computeSources(tx, c.rows.projectId, NOW, withoutQuery);
      const [page] = await tx<{ score: number; prompt_ids: string[] }[]>`
        select score, prompt_ids from public.source_pages
        where project_id = ${c.rows.projectId} and page_key = ${LIST}`;
      expect(page!.score).toBe(9);
      expect(new Set(page!.prompt_ids)).toEqual(new Set([edited!.id, won]));

      const runs = await sourceRuns(tx, c.rows.projectId, {
        from: new Date('2026-11-09T00:00:00Z'),
        to: new Date('2026-11-16T00:00:00Z'),
        prompts: [edited!.id],
        citations: 'own',
        brands: { id: c.rows.rivalBrandId },
      });
      expect(runs).toHaveLength(12);
      expect(runs[0]).toMatchObject({
        prompt_id: edited!.id,
        version: lost,
        engine: 'chatgpt',
        run: 1,
        at: new Date('2026-11-10T06:00:00Z'),
        status: 'ok',
        model_label: 'gpt-6',
        extraction: {
          status: 'complete',
          brands: [{ brand_id: c.rows.rivalBrandId, name: 'PipeLoop', role: 'rival' }],
          citations: [{ url: 'https://corvana.com/pricing', class: 'own' }],
        },
      });
      expect(runs.slice(1).every((run) => run.extraction?.citations.length === 0)).toBe(true);
    });
  });

  it('forgets a page nobody cites any more, but not one a fix or a person needs', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      await answered(tx, c);
      await computeSources(tx, c.rows.projectId, NOW, withoutQuery);
      const idOf = async (key: string) => {
        const [row] = await tx<{ id: string }[]>`
          select id from public.source_pages where project_id = ${c.rows.projectId} and page_key = ${key}`;
        return row!.id;
      };
      const [list, rare] = [await idOf(LIST), await idOf('https://rare.example/list')];
      await asUser(tx, c.user, async (me) => {
        await me`select public.create_fix(p_project_id => ${c.rows.projectId}, p_type => 'get_listed',
                                          p_title => 'Get listed', p_targets => '[]', p_page_id => ${list})`;
        await me`select public.mark_page_names_us(${rare}, true)`;
      });
      await computeSources(tx, c.rows.projectId, new Date('2027-01-20T10:00:00Z'), withoutQuery);
      expect(await sitesOf(tx, c)).toHaveLength(0);
      expect([...(await pagesOf(tx, c))]).toEqual([
        { page_key: LIST, answers: 0, previous_answers: null, score: 0 },
        { page_key: 'https://rare.example/list', answers: 0, previous_answers: null, score: 0 },
      ]);
    });
  });

  it('keeps a business profile that may be the client’s in doubt, with whose it may be (step 09)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const profile = webCitation('https://maps.example/corvana', {
        kind: 'business_profile',
        title: 'Corvana Salon, Pune',
        url: null,
        host: null,
        site: null,
        review_brand_ids: [c.rows.clientBrandId],
      });
      await fillCheck(tx, c.project, {
        promptId: c.rows.promptId,
        at: '2026-11-24T06:00:00Z',
        runs: everyRun((engine) => ({ names: [], cites: engine === 'gemini' ? [profile] : [] })),
      });
      await settleMetrics(tx, c, NOW);
      await computeSources(tx, c.rows.projectId, NOW);
      const rows = await tx`
        select kind, answers, review_brand_ids from public.cited_sites where project_id = ${c.rows.projectId}`;
      expect([...rows]).toEqual([
        { kind: 'business_profile', answers: 3, review_brand_ids: [c.rows.clientBrandId] },
      ]);
    });
  });
});

describe('when a project is counted again', () => {
  it('waits for its metrics, then rests three hours, and counts again only for something new', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const due = async (now: Date) =>
        (await sourcesDue(tx, now, 10_000)).find((project) => project.projectId === c.rows.projectId);
      const names = (): Omit<FilledRun, 'engine' | 'run'> => ({
        names: [c.pipeloop],
        cites: [webCitation(LIST)],
      });
      const check = { promptId: c.rows.promptId, at: '2026-11-10T06:00:00Z', runs: everyRun(names) };
      await fillCheck(tx, c.project, { ...check, at: '2026-12-08T06:00:00Z', open: true });
      expect(await due(NOW)).toBeUndefined();
      await fillCheck(tx, c.project, check);
      // Its metrics say which questions a rival wins, so they come first.
      expect(await due(NOW)).toBeUndefined();
      await settleMetrics(tx, c, NOW);
      expect(await due(NOW)).toEqual({ ...c.project, tracked: true });

      await computeSources(tx, c.rows.projectId, NOW);
      expect(await due(after(NOW, HOUR_MS))).toBeUndefined();
      expect(await due(after(NOW, SOURCES_REST_MS + 1))).toBeUndefined();
      await requestMetricWeeks(tx, c.project, ['2026-11-09'], 'test');
      await settleMetrics(tx, c, after(NOW, HOUR_MS));
      expect(await due(after(NOW, 2 * HOUR_MS))).toBeUndefined();
      expect(await due(after(NOW, SOURCES_REST_MS + 1))).toBeDefined();

      // The check of 10 November leaves the 30 days on 10 December, and the 30 before them a month on.
      await computeSources(tx, c.rows.projectId, after(NOW, 4 * HOUR_MS));
      expect(await due(new Date('2026-12-09T23:00:00Z'))).toBeUndefined();
      expect(await due(new Date('2026-12-10T01:00:00Z'))).toBeDefined();
      await computeSources(tx, c.rows.projectId, new Date('2026-12-10T01:00:00Z'));
      expect(await due(new Date('2027-01-08T12:00:00Z'))).toBeUndefined();
      expect(await due(new Date('2027-01-09T12:00:00Z'))).toBeDefined();

      // Paused, its days stand still; what is edited still counts.
      await tx`update public.projects set status = 'paused' where id = ${c.rows.projectId}`;
      expect(await due(new Date('2027-01-09T12:00:00Z'))).toBeUndefined();
      await requestMetricWeeks(tx, c.project, ['2026-11-09'], 'test');
      await settleMetrics(tx, c, new Date('2027-01-09T12:00:00Z'));
      expect(await due(new Date('2027-01-09T13:00:00Z'))).toEqual({ ...c.project, tracked: false });
      await tx`update public.projects set status = 'archived' where id = ${c.rows.projectId}`;
      expect(await due(new Date('2027-01-09T13:00:00Z'))).toBeUndefined();
    });
  });

  it('keeps the days of a client nobody checks any more, until it goes on (S12-43)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const counted = async () => {
        const [days] = await tx<{ from: string; to: string }[]>`
          select to_char(window_from, 'YYYY-MM-DD') as "from", to_char(window_to, 'YYYY-MM-DD') as "to"
          from public.source_snapshots where project_id = ${c.rows.projectId}`;
        return { days, sites: await sitesOf(tx, c), pages: await pagesOf(tx, c) };
      };
      await answered(tx, c);
      await computeSources(tx, c.rows.projectId, NOW);
      const then = await counted();
      expect(then.days).toEqual({ from: '2026-11-06', to: '2026-12-06' });

      // Its trial is over: tracking stops and the data is kept (S07-04).
      const spring = new Date('2027-03-01T10:00:00Z');
      await tx`
        update public.workspaces
        set plan_id = 'trial', plan_started_at = now() - interval '20 days', plan_ends_at = now() - interval '6 days'
        where id = ${c.ws.id}`;
      await computeSources(tx, c.rows.projectId, spring);
      expect(await counted()).toEqual(then);
      await tx`update public.workspaces set plan_id = 'growth', plan_ends_at = null where id = ${c.ws.id}`;
      await tx`update public.projects set status = 'paused' where id = ${c.rows.projectId}`;
      await computeSources(tx, c.rows.projectId, spring);
      expect(await counted()).toEqual(then);

      // A check that closed after the last count, or before any, still counts.
      await fillCheck(tx, c.project, {
        promptId: c.rows.promptId,
        at: '2026-12-08T06:00:00Z',
        runs: everyRun(() => ({ names: [c.pipeloop], cites: [webCitation(LIST)] })),
      });
      for (const before of ['a count', 'none']) {
        if (before === 'none')
          await tx`delete from public.source_snapshots where project_id = ${c.rows.projectId}`;
        await computeSources(tx, c.rows.projectId, spring);
        expect((await counted()).days, before).toEqual({ from: '2026-11-09', to: '2026-12-09' });
      }

      await tx`update public.projects set status = 'active' where id = ${c.rows.projectId}`;
      await computeSources(tx, c.rows.projectId, spring);
      expect(await counted()).toMatchObject({ days: { from: '2027-01-31', to: '2027-03-02' }, sites: [] });
    });
  });
});

describe('a fix’s questions, before and after (F5-11, F5-12)', () => {
  const DONE = '2026-10-14T09:00:00Z';
  const BEFORE = ['2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'];
  const AFTER = ['2026-10-26', '2026-11-02', '2026-11-09', '2026-11-16'];

  it('waits for two weeks of answers, then suggests “Won” for a rise beyond normal swing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const prompts = [
        c.rows.promptId,
        await fillPrompt(tx, c.project, 'crm for a travel agency'),
        await fillPrompt(tx, c.project, 'crm with a mobile app'),
      ];
      const week = async (monday: string, named: (engine: Engine, run: number) => boolean) => {
        for (const promptId of prompts)
          await fillCheck(tx, c.project, {
            promptId,
            at: `${monday}T06:00:00Z`,
            runs: everyRun((engine, run) => ({ names: named(engine, run) ? [c.corvana] : [c.pipeloop] })),
          });
      };
      for (const monday of BEFORE) await week(monday, (engine, run) => engine === 'chatgpt' && run === 1);
      await week(AFTER[0]!, (_, run) => run < 3);
      await settleMetrics(tx, c, new Date('2026-10-26T12:00:00Z'));
      const [fix] = await asUser(
        tx,
        c.user,
        (me) => me<{ id: string }[]>`
          select public.create_fix(p_project_id => ${c.rows.projectId}, p_type => 'get_listed', p_title => 'Get listed',
            p_targets => ${me.json(prompts.map((prompt_id) => ({ prompt_id })))}) as id`,
      );
      const stored = async () => {
        const [row] = await tx<{ evidence: Record<string, unknown> | null; at: Date | null; won: boolean }[]>`
          select evidence, evidence_at as at, won_supported as won from public.fixes where id = ${fix!.id}`;
        return row!;
      };
      // Not done, not measured.
      await measureFixes(tx, new Date('2026-10-27T00:00:00Z'), { limit: 10_000 });
      expect(await stored()).toEqual({ evidence: null, at: null, won: false });

      await tx`update public.fixes set status = 'done', done_at = ${DONE}::timestamptz where id = ${fix!.id}`;
      await measureFixes(tx, new Date('2026-10-27T00:00:00Z'), { limit: 10_000 });
      expect(await stored()).toMatchObject({
        evidence: {
          before: { mentions: 12, runs: 144, weeks: 4 },
          after: { mentions: 24, runs: 36, weeks: 1 },
          verdict: 'too_early_to_tell',
          left_out: 0,
        },
        won: false,
      });

      for (const monday of AFTER.slice(1)) await week(monday, (_, run) => run < 3);
      const measuredAt = new Date('2026-11-17T12:00:00Z');
      // Not while the new weeks are being computed.
      await measureFixes(tx, measuredAt, { limit: 10_000 });
      expect((await stored()).evidence).toMatchObject({ verdict: 'too_early_to_tell' });
      await settleMetrics(tx, c, new Date('2026-11-17T11:00:00Z'));
      const { suggested } = await measureFixes(tx, measuredAt, { limit: 10_000 });
      expect(suggested).toBeGreaterThanOrEqual(1);
      expect(await stored()).toMatchObject({
        evidence: {
          before: { mentions: 12, runs: 144, weeks: 4 },
          after: { mentions: 96, runs: 144, weeks: 4 },
          verdict: 'real_change',
        },
        at: measuredAt,
        won: true,
      });
      // With that behind it, a person confirms without a note.
      await asUser(tx, c.user, (me) => me`select public.set_fix_status(${fix!.id}, 'won', null)`);

      // Nothing new, nothing measured. Late answers count once more; then its weeks are over.
      await measureFixes(tx, after(measuredAt, DAY_MS), { limit: 10_000 });
      expect((await stored()).at).toEqual(measuredAt);
      const last = new Date('2026-12-10T12:00:00Z');
      for (const at of [last, after(last, 7 * DAY_MS)]) {
        await requestMetricWeeks(tx, c.project, ['2026-11-16'], 'test');
        await settleMetrics(tx, c, after(at, -HOUR_MS));
        await measureFixes(tx, at, { limit: 10_000 });
        expect(await stored()).toMatchObject({ at: last, won: true });
      }
    });
  });

  it('keeps “Won” supported whatever later weeks say, and measures a fix without questions as nothing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const c = await customer(tx);
      const [fix] = await asUser(
        tx,
        c.user,
        (me) => me<{ id: string }[]>`
          select public.create_fix(p_project_id => ${c.rows.projectId}, p_type => 'add_schema',
                                   p_title => 'Add schema', p_targets => '[]') as id`,
      );
      await tx`
        update public.fixes set status = 'won', done_at = ${DONE}::timestamptz, won_at = now(), won_supported = true
        where id = ${fix!.id}`;
      await measureFixes(tx, new Date('2026-10-27T00:00:00Z'), { limit: 10_000 });
      const [row] = await tx`select evidence, won_supported from public.fixes where id = ${fix!.id}`;
      expect(row).toMatchObject({
        evidence: { before: { runs: 0 }, after: { runs: 0 }, verdict: 'too_early_to_tell' },
        won_supported: true,
      });
    });
  });
});
