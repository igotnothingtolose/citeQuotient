import { addDays, DAILY_READING_CHECKS, type StoredClaim } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  alertCells,
  alertCheckInput,
  alertCheckKey,
  alertChecksDue,
  ALERT_READ_HOURS,
  answersNaming,
  computeMetricWeek,
  watchedProject,
  type AlertCheckId,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  everyRun,
  fillAudit,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  setAlertsAside,
  workOutNumbers,
  type FilledRun,
  type Tx,
} from './support';

// Which checks the alert rules can run over, and what they read about one (step 14; F7-01 to F7-04).
// Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** A Wednesday; its week began on Monday 30 November. */
const NOW = new Date('2026-12-02T09:00:00Z');
const WEEK = '2026-11-30';

async function start(tx: Tx) {
  await setAlertsAside(tx);
  const priya = await createUser(tx, 'priya', { confirmed: true });
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital', 'growth');
  const rows = await fillWorkspace(tx, priya, ws.id, { invite: false });
  const project = { workspaceId: ws.id, projectId: rows.projectId };
  const client = { brand_id: rows.clientBrandId, name: 'Corvana', role: 'client' } as const;
  const rival = { brand_id: rows.rivalBrandId, name: 'PipeLoop', role: 'rival' } as const;
  return {
    priya,
    project,
    client,
    rival,
    promptId: rows.promptId,
    /** A check on a day of 2026, `12-01`; both brands named in each answer unless it says otherwise. */
    check: (
      day: string,
      over: { promptId?: string; runs?: readonly FilledRun[]; open?: boolean; hour?: string } = {},
    ) =>
      fillCheck(tx, project, {
        promptId: over.promptId ?? rows.promptId,
        at: `2026-${day}T${over.hour ?? '06'}:00:00Z`,
        runs: over.runs ?? everyRun(() => ({ names: [client, rival] })),
        open: over.open,
      }),
    /** Some of its answers never came back. */
    makePartial: (checkId: string) => tx`update public.checks set status = 'partial' where id = ${checkId}`,
    daily: () => fillPrompt(tx, project, 'which crm has the best reviews now', { schedule: 'daily' }),
    compute: () => workOutNumbers(tx, project.projectId, NOW),
    due: (now = NOW, skip: string[] = []) =>
      alertChecksDue(tx, now, { limit: 10, projectId: project.projectId, skip }).then((found) =>
        found.map((each) => `${each.cadence} ${each.check}`),
      ),
    week: (check = WEEK): AlertCheckId => ({ ...project, cadence: 'weekly', check }),
    day: (check: string): AlertCheckId => ({ ...project, cadence: 'daily', check }),
  };
}

describe('a check is judged once it is whole (F7-01)', () => {
  it('waits for the numbers of its week, and for a week whose numbers failed until they are in', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, compute, due } = await start(tx);
      expect(await due()).toEqual([]);
      await check('12-01');
      expect(await due()).toEqual([]);
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);

      await tx`update public.metric_requests set error = 'boom' where project_id = ${project.projectId}`;
      expect(await due()).toEqual([]);
      await tx`insert into public.metric_requests (workspace_id, project_id, week, reasons)
               values (${project.workspaceId}, ${project.projectId}, ${WEEK}, '{test}')`;
      expect(await due()).toEqual([]);
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);
    });
  });

  it('waits for a check that is still open, and for answers the model has to read, but not for ever', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, compute, due } = await start(tx);
      const { linkIds, checkId } = await check('12-01', { open: true });
      await compute();
      expect(await due()).toEqual([]);

      const [link] = linkIds;
      const read = (status: string) => tx`
        update public.extractions e set status = ${status}
        from public.answer_links l where l.id = ${link!} and e.answer_id = l.answer_id`;
      await read('pending_llm');
      await tx`update public.checks set status = 'complete', closed_at = ${new Date('2026-12-01T10:00:00Z')}
               where id = ${checkId}`;
      await compute();
      expect(await due()).toEqual([]);
      const late = new Date(Date.parse('2026-12-01T10:00:00Z') + ALERT_READ_HOURS * 3_600_000);
      expect(await due(new Date(late.getTime() - 1000))).toEqual([]);
      expect(await due(late)).toEqual([`weekly ${WEEK}`]);

      await read('complete');
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);
      // A rival added a moment ago: its answers are about to be read again.
      await tx`insert into public.extraction_recomputes (workspace_id, project_id, reasons)
               values (${project.workspaceId}, ${project.projectId}, '{test}')
               on conflict do nothing`;
      expect(await due()).toEqual([]);
      expect(await due(late)).toEqual([`weekly ${WEEK}`]);
    });
  });

  it('waits for a question whose turn comes later in the week, not for one added since it began', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, compute, due } = await start(tx);
      const later = await fillPrompt(tx, project, 'crm with whatsapp integration', {
        since: '2026-11-02T09:00:00Z',
      });
      await fillPrompt(tx, project, 'crm for a sales team of 10', { since: '2026-12-01T09:00:00Z' });
      await check('12-01');
      await compute();
      expect(await due()).toEqual([]);
      // The week over, nothing more can come.
      expect(await due(new Date('2026-12-07T00:00:00Z'))).toEqual([`weekly ${WEEK}`]);
      await check('12-02', { promptId: later });
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);
    });
  });

  it('counts a question asked in its earlier wording this week as asked', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project, check, compute, due } = await start(tx);
      const first = await fillPrompt(tx, project, 'crm with whatsapp integration', {
        since: '2026-11-02T09:00:00Z',
      });
      await check('12-01', { promptId: first });
      await asUser(
        tx,
        priya,
        (as) => as`select public.edit_prompt_text(${first}, 'crm that works with whatsapp', false)`,
      );
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);
    });
  });

  it('comes in its order, unless the one before can no longer be judged', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, compute, due, week } = await start(tx);
      const before = await check('11-24', { open: true });
      await check('12-01');
      await compute();
      expect(await due()).toEqual([]);
      await tx`update public.checks set status = 'partial', closed_at = now() where id = ${before.checkId}`;
      await compute();
      expect(await due()).toEqual(['weekly 2026-11-23']);
      // One that keeps failing is left alone for a while, and so is what comes after it.
      expect(await due(NOW, [alertCheckKey(week('2026-11-23'))])).toEqual([]);

      const judged = (day: string) => tx`
        insert into public.alert_checks (project_id, workspace_id, cadence, checked_on, outcome)
        values (${project.projectId}, ${project.workspaceId}, 'weekly', ${day}, '{}')`;
      await judged('2026-11-23');
      expect(await due()).toEqual([`weekly ${WEEK}`]);
      // Two weeks later nobody needs to hear of it.
      expect(await due(new Date('2026-12-14T09:00:00Z'))).toEqual([]);
      await judged(WEEK);
      expect(await due()).toEqual([]);
    });
  });

  it('is a day for daily questions, apart from the weekly ones', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, daily, compute, due } = await start(tx);
      const asked = await daily();
      await check('11-28', { promptId: asked, hour: '02' });
      await check('12-01', { promptId: asked, hour: '02' });
      await check('12-02', { promptId: asked, hour: '02' });
      await check('12-02');
      await compute();
      // Four days back is too old.
      expect((await due()).sort()).toEqual(['daily 2026-12-01', `weekly ${WEEK}`]);
    });
  });

  it('is left out while nobody tracks the project', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, compute, due } = await start(tx);
      await check('12-01');
      await compute();
      expect(await due()).toEqual([`weekly ${WEEK}`]);
      const trying = async (change: (at: Tx) => Promise<unknown>) => {
        const found: string[][] = [];
        await tx
          .savepoint(async (at) => {
            await change(at);
            found.push(await due());
            throw new Error('undo');
          })
          .catch((error: Error) => {
            if (error.message !== 'undo') throw error;
          });
        return found[0];
      };
      expect(
        await trying(
          (at) => at`update public.projects set status = 'archived' where id = ${project.projectId}`,
        ),
      ).toEqual([]);
      expect(
        await trying(
          (at) => at`
            update public.workspaces set plan_started_at = now() - interval '40 days', plan_ends_at = now() - interval '1 day'
            where id = ${project.workspaceId}`,
        ),
      ).toEqual([]);
    });
  });

  it('is never an audit’s', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, priya } = await start(tx);
      const audit = await fillAudit(tx, project.workspaceId, { createdBy: priya.id });
      const own = { workspaceId: project.workspaceId, projectId: audit.projectId };
      const question = await fillPrompt(tx, own, 'best crm for a dentist');
      await fillCheck(tx, own, {
        promptId: question,
        at: '2026-12-01T06:00:00Z',
        runs: everyRun(() => ({})),
      });
      await workOutNumbers(tx, own.projectId, NOW);
      expect(await alertChecksDue(tx, NOW, { limit: 10, projectId: own.projectId })).toEqual([]);
      expect(await watchedProject(tx, own.projectId)).toBeNull();
    });
  });
});

describe('what the rules read about a check', () => {
  it('is the project as it is watched', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project, client, rival } = await start(tx);
      const [fact] = await tx<{ id: string }[]>`
        select id from public.facts where project_id = ${project.projectId}`;
      await tx`insert into public.facts (workspace_id, project_id, field, value, source, source_url)
               values (${project.workspaceId}, ${project.projectId}, 'plan', 'Growth', 'website',
                       'https://corvana.com/pricing')`;
      await tx`insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
               values (${project.workspaceId}, ${project.projectId}, 'Corvana Pay', 'client', ${client.brand_id})`;
      await tx`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${project.workspaceId}, ${project.projectId}, 'Excel', 'not_a_brand')`;
      await asUser(
        tx,
        priya,
        (as) => as`select public.set_alert_rule(${project.projectId}, 'new_rival', false)`,
      );
      const watched = await watchedProject(tx, project.projectId);
      expect(watched).toMatchObject({
        project: { id: project.projectId, name: 'Corvana CRM' },
        client: { id: client.brand_id, name: 'Corvana' },
        rivals: [{ id: rival.brand_id, name: 'PipeLoop' }],
        // What was read from the site and nobody confirmed is not held against anybody.
        sheet: [{ id: fact!.id, field: 'price', value: 'Starter plan ₹799/month' }],
        rules: { sov_drop: true, new_rival: false, wrong_fact: true },
      });
      expect(watched!.brands.map(({ name, aliases }) => [name, aliases])).toEqual([
        ['Corvana', ['कोर्वाना']],
        ['Corvana Pay', []],
        ['PipeLoop', []],
      ]);
      expect(watched!.ignored).toContain('Excel');
    });
  });

  it('is each question’s share on every engine and on all of them, in this check and the ones before', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, client, rival, check, compute, week, promptId } = await start(tx);
      await check('11-24');
      const { checkId } = await check('12-01', {
        runs: everyRun((engine) => ({ names: engine === 'gemini' ? [rival] : [client, rival] })),
      });
      await compute();
      const input = (await alertCheckInput(tx, week()))!;
      expect(input.on).toBe('2026-12-01');
      expect(input.both).toBe(false);
      const read = (on: string, engine: string | null) =>
        input.readings.find((each) => each.on === on && each.engine === engine);
      expect(input.readings).toHaveLength(10);
      expect(read('2026-11-24', null)).toEqual({
        prompt_id: promptId,
        on: '2026-11-24',
        engine: null,
        mentions: 12,
        of: 24,
        valid: 12,
        requested: 12,
        partial: false,
      });
      expect(read('2026-12-01', null)).toMatchObject({ mentions: 9, of: 21 });
      expect(read('2026-12-01', 'gemini')).toMatchObject({ mentions: 0, of: 3, valid: 3, requested: 3 });

      // What the weeks say of the engines' labels and of new names; an engine with two labels in one week has
      // its answers counted by label too.
      expect(new Set(input.weekRows.map((row) => `${row.metric} ${row.week}`))).toEqual(
        new Set(['2026-11-23', WEEK].flatMap((at) => [`coverage ${at}`, `new_brands ${at}`])),
      );
      await tx`
        update public.answers a set model_label = 'gpt-6.1'
        from public.answer_links l
        where a.id = l.answer_id and l.engine = 'chatgpt' and l.run_index = 3 and l.check_id = ${checkId}`;
      await computeMetricWeek(tx, project.projectId, WEEK, NOW);
      const split = (await alertCheckInput(tx, week()))!.weekRows.filter(
        (row) => row.metric === 'mention_rate',
      );
      expect(split.map((row) => [row.model_label, row.result.n_valid]).sort()).toEqual([
        ['gpt-6', 2],
        ['gpt-6.1', 1],
      ]);
    });
  });

  it('is nothing of a branded question, and says when the project has questions of the other kind', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, daily, compute, week, day } = await start(tx);
      const branded = await fillPrompt(tx, project, 'is corvana any good', { branded: true });
      const asked = await daily();
      await check('12-01');
      await check('12-01', { promptId: branded });
      await check('12-02', { promptId: asked, hour: '02' });
      await compute();
      const weekly = (await alertCheckInput(tx, week()))!;
      expect(new Set(weekly.readings.map((each) => each.prompt_id)).size).toBe(1);
      expect(weekly.both).toBe(true);
      const one = (await alertCheckInput(tx, day('2026-12-02')))!;
      expect(new Set(one.readings.map((each) => each.prompt_id))).toEqual(new Set([asked]));
      expect(one).toMatchObject({ on: '2026-12-02', both: true });
      expect(await alertCheckInput(tx, day('2026-12-01'))).toBeNull();
    });
  });

  it('is what the answers say against the facts sheet, run by run, while somebody wants to hear it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, project, check, compute, week, promptId } = await start(tx);
      const claim = (value: string, contradicts: boolean): StoredClaim => ({
        fact_field: 'price',
        claimed_value: value,
        contradicts,
        quote: `Starter costs ${value}.`,
      });
      const { checkId } = await check('12-01', {
        runs: everyRun((engine, run) => ({
          claims:
            engine === 'gemini' && run < 3 ? [claim('₹999/month', true), claim('₹799/month', false)] : [],
        })),
      });
      await compute();
      const { claims } = (await alertCheckInput(tx, week()))!;
      expect(claims).toHaveLength(12);
      expect(claims.filter((each) => each.claims.length > 0)).toEqual(
        [1, 2].map((run) => ({
          prompt_id: promptId,
          engine: 'gemini',
          run,
          check_id: checkId,
          claims: [claim('₹999/month', true)],
        })),
      );
      await asUser(
        tx,
        priya,
        (as) => as`select public.set_alert_rule(${project.projectId}, 'wrong_fact', false)`,
      );
      expect((await alertCheckInput(tx, week()))!.claims).toEqual([]);
    });
  });

  it('reads the last three days of a daily question as its three runs', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, daily, compute, day } = await start(tx);
      const asked = await daily();
      const wrong: StoredClaim[] = [
        { fact_field: 'price', claimed_value: '₹999', contradicts: true, quote: 'It costs ₹999.' },
      ];
      const days = ['11-28', '11-29', '11-30', '12-01'];
      const checks: string[] = [];
      for (const [index, on] of days.entries()) {
        const { checkId } = await check(on, {
          promptId: asked,
          hour: '02',
          runs: [{ engine: 'chatgpt', run: 1, claims: index < 2 ? wrong : [] }],
        });
        checks.push(checkId);
      }
      await compute();
      const { claims } = (await alertCheckInput(tx, day('2026-12-01')))!;
      expect(claims.map((each) => [each.run, each.claims.length, each.check_id])).toEqual([
        [1, 1, checks[3]],
        [2, 0, checks[3]],
        [3, 0, checks[3]],
      ]);
      expect(claims).toHaveLength(DAILY_READING_CHECKS);
    });
  });

  it('is nothing of what a question says whose answers never all came back (F2-20)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, daily, compute, week, day, makePartial } = await start(tx);
      const wrong: StoredClaim = {
        fact_field: 'price',
        claimed_value: '₹999',
        contradicts: true,
        quote: 'It costs ₹999.',
      };
      const says = { runs: everyRun(() => ({ claims: [wrong] })) };
      const other = await fillPrompt(tx, project, 'crm for a small clinic');
      // The week before, days earlier, it was whole: that is no answer of this check.
      await check('11-28', says);
      const { checkId } = await check('12-01', says);
      const whole = await check('12-01', { ...says, promptId: other });
      await makePartial(checkId);
      const asked = await daily();
      const once = (index: number) => ({
        promptId: asked,
        hour: '02',
        runs: [{ engine: 'chatgpt' as const, run: 1, claims: index === 1 ? [] : [wrong] }],
      });
      const days: string[] = [];
      for (const [index, on] of ['11-28', '11-29', '11-30', '12-01', '12-02'].entries())
        days.push((await check(on, once(index))).checkId);
      await compute();
      const read = async (id: AlertCheckId) => (await alertCheckInput(tx, id))!;

      const { claims, partial } = await read(week());
      expect(partial).toBe(true);
      expect(new Set(claims.map((each) => each.check_id))).toEqual(new Set([whole.checkId]));
      expect(claims).toHaveLength(12);

      // A day is one of the three runs, or none while it is partial.
      const runs = async () => (await read(day('2026-12-02'))).claims.map((each) => each.claims.length);
      expect(await runs()).toEqual([1, 1, 1]);
      await makePartial(days[3]!);
      expect(await runs()).toEqual([0, 1, 1]);
      await makePartial(days[4]!);
      expect(await runs()).toEqual([]);
    });
  });

  it('is held for a week while its numbers read a partial check, which a branded question’s never is', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { project, check, daily, week, day, makePartial } = await start(tx);
      const read = async (id: AlertCheckId) => {
        const { partial, partialWeeks } = (await alertCheckInput(tx, id))!;
        return { partial, partialWeeks };
      };
      await check('12-01');
      expect(await read(week())).toEqual({ partial: false, partialWeeks: [] });
      const branded = await fillPrompt(tx, project, 'is Corvana any good', { branded: true });
      await makePartial((await check('12-01', { promptId: branded })).checkId);
      expect(await read(week())).toEqual({ partial: true, partialWeeks: [] });

      // Of a daily question a week reads the last 3 checks.
      const promptId = await daily();
      const ask = (on: string) =>
        check(on, { promptId, hour: '02', runs: [{ engine: 'chatgpt', run: 1, names: [] }] });
      await makePartial((await ask('11-30')).checkId);
      expect(await read(day('2026-11-30'))).toEqual({ partial: true, partialWeeks: [WEEK] });
      for (const on of ['12-01', '12-02']) await ask(on);
      expect(await read(day('2026-12-02'))).toEqual({ partial: false, partialWeeks: [WEEK] });
      await ask('12-03');
      expect(await read(day('2026-12-03'))).toEqual({ partial: false, partialWeeks: [] });
    });
  });

  it('knows the partial weeks as far back as new names are read, and those names with them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, compute, week, makePartial } = await start(tx);
      const first = { runs: everyRun((_, run) => ({ strangers: run === 1 ? ['Ledgerly'] : [] })) };
      for (const on of ['09-30', '10-07', '11-24', '12-01']) {
        const { checkId } = await check(on, first);
        if (on !== '12-01') await makePartial(checkId);
      }
      await compute();
      const { partialWeeks, weekRows } = (await alertCheckInput(tx, week()))!;
      expect(partialWeeks).toEqual(['2026-10-05', '2026-11-23']);
      const weeksOf = (metric: string) =>
        weekRows.filter((row) => row.metric === metric).map((row) => row.week);
      expect(weeksOf('new_brands')).toEqual(['2026-10-05', '2026-11-23', WEEK]);
      expect(new Set(weeksOf('coverage'))).toEqual(new Set(['2026-11-23', WEEK]));
    });
  });

  it('is which brands each answer named, beside the check before the drop', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { client, rival, check, daily, compute, week, day } = await start(tx);
      await check('11-17', { runs: everyRun(() => ({ names: [client] })) });
      await check('11-24', { runs: everyRun(() => ({ names: [rival] })) });
      await check('12-01');
      const asked = await daily();
      // The two drops in a row are the last 6 days; before them the client was named alone.
      for (let index = 0; index < 8; index += 1)
        await check(addDays('2026-11-24', index).slice(5), {
          promptId: asked,
          hour: '02',
          runs: [{ engine: 'gemini', run: 1, names: index < 2 ? [client] : [rival] }],
        });
      await compute();
      const weekly = await alertCells(tx, week());
      const named = (cells: typeof weekly.cells) => {
        const seen = new Set<string>();
        for (const cell of cells) for (const { brand_id } of cell.brands) if (brand_id) seen.add(brand_id);
        return [...seen].sort();
      };
      expect(weekly.cells.length).toBeGreaterThan(0);
      expect(named(weekly.cells)).toEqual([client.brand_id, rival.brand_id].sort());
      expect(named(weekly.before)).toEqual([rival.brand_id]);
      const days = await alertCells(tx, day('2026-12-01'));
      expect(named(days.cells)).toEqual([rival.brand_id]);
      expect(named(days.before)).toEqual([client.brand_id]);
    });
  });

  it('is an answer that names a new brand, the latest', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { check, week } = await start(tx);
      const names = (day: string, brand: string, at: number) => {
        let index = 0;
        return check(day, { runs: everyRun(() => ({ strangers: index++ === at ? [brand] : [] })) });
      };
      await names('11-24', 'Ledgerly', 1);
      const { linkIds } = await names('12-01', 'Ledgerly', 4);
      const found = await answersNaming(tx, week(), ['Ledgerly', 'Nobody']);
      expect([...found]).toEqual([['Ledgerly', linkIds[4]]]);
      expect(await answersNaming(tx, week(), [])).toEqual(new Map());
    });
  });
});
