import { randomUUID } from 'node:crypto';
import { ENGINES, type Engine } from '@cq/core';
import { addWeeks } from '@cq/db/pipeline';
import {
  DATABASE_URL,
  createUser,
  createWorkspace,
  everyRun,
  fillCheck,
  fillPrompt,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { countByChance, replayWeeks, undone } from '../src/replay';
import { missingWeeks, replayLines } from '../src/replay-words';

/*
 * `pnpm alerts:replay` from the answers in the database to what the founders read (step 14 section 8,
 * instruction 3): weeks like the repeat's go through the worker's own rules. Everything runs in a
 * transaction that is rolled back. Needs Postgres only.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** The week of the stored answers, which the repeat's weeks come after. */
const STORED = '2026-11-30';
const NOW = new Date('2026-12-31T09:00:00Z');
const QUESTIONS = 5;

/** A project with a client and five rivals, all of them named in every answer, for `weeks` weeks. */
async function steady(tx: Tx, weeks: number) {
  const owner = await createUser(tx, 'priya', { confirmed: true });
  const { id: workspaceId } = await createWorkspace(tx, owner, 'agency', 'Real-data demo', 'growth');
  const { projectId, clientBrandId, rivalBrandId, promptId } = await fillWorkspace(tx, owner, workspaceId, {
    invite: false,
  });
  const project = { workspaceId, projectId };
  const others = await tx<{ id: string; name: string }[]>`
    insert into public.brands (workspace_id, project_id, name, role)
    select ${workspaceId}, ${projectId}, name, 'rival'
    from unnest(array['Briskly', 'Salesmint', 'Dermora', 'Kylas']) as name
    returning id, name`;
  const brands = [
    { brand_id: clientBrandId, name: 'Corvana', role: 'client' as const },
    ...[{ id: rivalBrandId, name: 'PipeLoop' }, ...others].map(({ id, name }) => ({
      brand_id: id,
      name,
      role: 'rival' as const,
    })),
  ];
  const questions = [promptId];
  while (questions.length < QUESTIONS)
    questions.push(await fillPrompt(tx, project, `replayed question ${questions.length + 1}`));
  /** Every question once, on the Wednesday of a week; `without` leaves the client out of an engine. */
  const week = async (monday: string, without?: Engine): Promise<void> => {
    for (const question of questions)
      await fillCheck(tx, project, {
        promptId: question,
        at: new Date(Date.parse(`${monday}T06:00:00Z`) + 2 * 86_400_000).toISOString(),
        runs: everyRun((engine) => ({
          names: engine === without ? brands.filter(({ role }) => role !== 'client') : brands,
        })),
      });
  };
  for (let index = 0; index < weeks; index += 1) await week(addWeeks(STORED, index));
  return { projectId, week };
}

describe('pnpm alerts:replay', () => {
  it('puts the weeks after the stored answers through the worker’s rules and counts what fires', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { projectId, week } = await steady(tx, 4);
      const last = addWeeks(STORED, 4);
      await week(last, 'ai_mode');

      const replay = await replayWeeks(tx, { projectIds: [projectId], after: STORED, now: NOW });
      expect(replay.weeks).toEqual([1, 2, 3, 4].map((index) => addWeeks(STORED, index)));
      expect(missingWeeks(replay)).toBeNull();
      expect(replay.projects[0]!.brands).toHaveLength(6);
      // Only one engine moved, and it is measured from these weeks alone.
      const sigma = (engine: string) => replay.noise.find((own) => own.engine === engine)?.sigma;
      expect(sigma('chatgpt')).toBe(0);
      expect(sigma('ai_mode')).toBeGreaterThan(0.03);

      // As the weeks came: the stored week and the first three make the fourth the first to be judged.
      const outcomes = replay.checks.map(({ verdict }) =>
        Object.fromEntries(verdict.series.map(({ engine, outcome }) => [engine ?? 'all', outcome])),
      );
      expect(outcomes.slice(0, 3).flatMap((own) => Object.values(own))).toEqual(Array(15).fill('learning'));
      expect(outcomes[3]).toMatchObject({ ai_mode: 'fires', chatgpt: 'no_alert' });
      expect(
        replay.checks.map(({ told }) => told.map(({ finding, told: how }) => [finding.key, how])),
      ).toEqual([[], [], [], [['sov_drop:ai_mode', 'new']]]);

      // As if each had come last, for all six brands: the client falls on one engine in one week.
      const { series } = countByChance(replay.chance);
      expect(replay.chance).toHaveLength(4 * 6 * (1 + ENGINES.length));
      expect(series.find(({ engine }) => engine === 'ai_mode')).toMatchObject({ judged: 24, fired: 1 });
      expect(series.find(({ engine }) => engine === 'gemini')).toMatchObject({ judged: 24, fired: 0 });

      const lines = replayLines(replay);
      expect(lines).toContain('  Corvana CRM: 6 tracked brands, 5 questions answered in full in every week');
      expect(lines).toContain(
        '    Week of 28 December 2026: Corvana CRM · Google AI Mode: share of voice fell from 16.7% to 0% this week. ' +
          'Normal weekly swing is about 8.9 points. See the answers.',
      );
      expect(lines.join('\n')).toMatch(/Google AI Mode +24 +1 +0\.18/);
    });
  });

  it('judges nothing before all four weeks are there', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { projectId } = await steady(tx, 2);
      const replay = await replayWeeks(tx, { projectIds: [projectId], after: STORED, now: NOW });
      expect(replay).toMatchObject({ weeks: [addWeeks(STORED, 1)], checks: [], chance: [] });
      expect(missingWeeks(replay)).toContain('only 1 week of the 4-week repeat (7 December 2026)');
      const [stored] = await tx<{ count: number }[]>`
        select count(*)::int as count from public.metric_values where project_id = ${projectId}`;
      expect(stored?.count).toBe(0);
    });
  });

  it('leaves the database as it was', async () => {
    const key = `replay-test-${randomUUID()}`;
    const inside = await undone(sql, async (tx) => {
      await tx`insert into public.ops_flags (key, value) values (${key}, '{}')`;
      return tx<{ key: string }[]>`select key from public.ops_flags where key = ${key}`;
    });
    expect(inside.map((row) => row.key)).toEqual([key]);
    expect(await sql`select key from public.ops_flags where key = ${key}`).toHaveLength(0);
    await expect(undone(sql, () => Promise.reject(new Error('it broke')))).rejects.toThrow('it broke');
  });
});
