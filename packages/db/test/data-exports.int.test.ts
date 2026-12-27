import { dataExportObjectKey } from '@cq/adapters';
import { startOfDay, type Day } from '@cq/billing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimDataExport,
  dropOldExports,
  EXPORT_ATTEMPTS,
  exportedProjects,
  exportedReports,
  failDataExport,
  finishDataExport,
} from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillAudit,
  fillGrownQueue,
  fillReport,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type Tx,
} from './support';

// The copy of its data that a workspace's Owner can ask for (step 15 section 4.7; F8-13, SP-33): who may, how
// often, how a worker takes it, and what becomes of its file. What is in it is told in `apps/worker`. The clock
// stands in 2020, years before any other in the database, so no other copy is due by it.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

const MINUTE = 60_000;
const at = (day: Day, minutes = 0) => new Date(startOfDay(day).getTime() + minutes * MINUTE);
const NOW = at('2020-12-21', 600);
const later = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

async function agency(tx: Tx) {
  const owner = await createUser(tx, 'owner');
  const { id } = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
  return { owner, id };
}

const ask = (tx: Tx, user: { id: string; email: string }, workspaceId: string) =>
  asUser(tx, user, (as) => as`select public.request_data_export(${workspaceId})`);

/** The copy as the Owner's page reads it. */
const seen = async (tx: Tx, user: { id: string; email: string }, workspaceId: string) => {
  const [row] = await asUser(
    tx,
    user,
    (as) => as<{ id: string; state: string; bytes: string | null }[]>`
      select id, state, bytes from public.data_exports where workspace_id = ${workspaceId}`,
  );
  return row;
};

/** Asked for on the clock of these tests. */
async function asked(tx: Tx, owner: { id: string; email: string }, id: string) {
  await ask(tx, owner, id);
  await tx`update public.data_exports set requested_at = ${NOW}, due_at = ${NOW} where workspace_id = ${id}`;
}

const queued = async (tx: Tx, key: string) =>
  (await tx`select 1 from private.files_to_delete where key = ${key}`).length === 1;

describe('asking for a copy (F8-13)', () => {
  it('is the Owner’s, one at a time, and is written into the audit log', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const admin = await createUser(tx, 'admin');
      await tx`insert into public.members (workspace_id, user_id, role) values (${id}, ${admin.id}, 'admin')`;
      expect((await refusal(ask(tx, admin, id))).hint).toBe('not_owner');
      expect((await refusal(ask(tx, await createUser(tx, 'stranger'), id))).hint).toBe('not_owner');

      await ask(tx, owner, id);
      const first = await seen(tx, owner, id);
      expect(first).toMatchObject({ state: 'requested', bytes: null });
      expect(await seen(tx, admin, id)).toBeUndefined();
      // Asked for again while it is made: it is the one.
      await ask(tx, owner, id);
      expect((await seen(tx, owner, id))!.id).toBe(first!.id);
      const log = await tx`
        select actor_id, action from public.audit_log
        where workspace_id = ${id} and action = 'workspace.export_requested'`;
      expect(log).toMatchObject([{ actor_id: owner.id }]);
    });
  });

  it('is there after the plan has ended and while the workspace waits for its deletion', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${id})`);
      await ask(tx, owner, id);
      expect(await seen(tx, owner, id)).toMatchObject({ state: 'requested' });
    });
  });

  it('gives a new one in place of the last, but not of one made minutes ago', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await ask(tx, owner, id);
      const first = (await seen(tx, owner, id))!;
      const finished = (state: string, minutes: number) => tx`
        update public.data_exports
        set state = ${state}, finished_at = now() - make_interval(mins => ${minutes}),
            bytes = ${state === 'ready' ? 2048 : null}
        where workspace_id = ${id}`;
      await finished('ready', 5);
      expect((await refusal(ask(tx, owner, id))).hint).toBe('export_rate');

      await finished('ready', 11);
      await ask(tx, owner, id);
      const second = (await seen(tx, owner, id))!;
      expect(second).toMatchObject({ state: 'requested', bytes: null });
      expect(second.id).not.toBe(first.id);
      // The first one's file goes, under the key it was stored by.
      expect(await queued(tx, dataExportObjectKey(id, first.id))).toBe(true);

      // One that could not be made is asked for again at once.
      await finished('failed', 0);
      await ask(tx, owner, id);
      expect(await seen(tx, owner, id)).toMatchObject({ state: 'requested' });
    });
  });
});

describe('making one', () => {
  it('is given to one worker, and to the next when that one was stopped halfway', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      expect(await claimDataExport(tx, NOW)).toBeNull();
      await asked(tx, owner, id);
      const job = await claimDataExport(tx, NOW);
      expect(job).toMatchObject({ workspaceId: id, attempt: 1 });
      expect(await claimDataExport(tx, later(29))).toBeNull();
      expect(await claimDataExport(tx, later(30))).toEqual({ ...job, attempt: 2 });

      const file = { key: dataExportObjectKey(id, job!.id), bytes: 5_000_000_000 };
      expect(await finishDataExport(tx, job!, file, later(31))).toBe(true);
      expect(await seen(tx, owner, id)).toEqual({ id: job!.id, state: 'ready', bytes: '5000000000' });
      // The worker that was slow comes in after all: nothing changes, and the file stays.
      expect(await finishDataExport(tx, job!, file, later(32))).toBe(false);
      expect(await queued(tx, file.key)).toBe(false);
      expect(await claimDataExport(tx, later(600))).toBeNull();
    });
  });

  it('is tried again after a few minutes, and given up after the last attempt', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await asked(tx, owner, id);
      let minutes = 0;
      for (let attempt = 1; attempt < EXPORT_ATTEMPTS; attempt += 1) {
        const job = await claimDataExport(tx, later(minutes));
        expect(job!.attempt).toBe(attempt);
        expect(await failDataExport(tx, job!, later(minutes))).toBe(false);
        expect(await claimDataExport(tx, later(minutes + 1))).toBeNull();
        minutes += 2;
      }
      const last = await claimDataExport(tx, later(minutes));
      expect(await failDataExport(tx, last!, later(minutes))).toBe(true);
      expect(await seen(tx, owner, id)).toMatchObject({ state: 'failed', bytes: null });
      expect(await failDataExport(tx, last!, later(minutes))).toBe(false);
    });
  });

  it('takes the one that has waited longest, and one at a time', async () => {
    await inTest(async (tx) => {
      const ids = await fillGrownQueue(tx, 'data_exports', async (id) => {
        await tx`insert into public.workspaces (id, name, type, billing_country)
                 values (${id}, 'Northlight Digital', 'agency', 'IN')`;
        await tx`insert into public.data_exports (workspace_id, requested_at, due_at) values (${id}, ${NOW}, ${NOW})`;
      });
      await tx`update public.data_exports set requested_at = ${later(-1)} where workspace_id = ${ids[3]!}`;
      expect(await claimDataExport(tx, NOW)).toMatchObject({ workspaceId: ids[3] });
      const [taken] = await tx<{ count: number }[]>`
        select count(*)::int as count from public.data_exports where attempts > 0`;
      expect(taken).toEqual({ count: 1 });
    });
  });
});

describe('its file (SP-33)', () => {
  it('is removed after a week', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await asked(tx, owner, id);
      const job = (await claimDataExport(tx, NOW))!;
      const file = { key: dataExportObjectKey(id, job.id), bytes: 2048 };
      await finishDataExport(tx, job, file, NOW);
      expect(await dropOldExports(tx, later(7 * 24 * 60 - 1))).toBe(0);
      expect(await dropOldExports(tx, later(7 * 24 * 60))).toBe(1);
      expect(await seen(tx, owner, id)).toBeUndefined();
      expect(await queued(tx, file.key)).toBe(true);
    });
  });

  it('goes with the workspace, also when it is stored a moment after that is gone', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      await asked(tx, owner, id);
      const job = (await claimDataExport(tx, NOW))!;
      const file = { key: dataExportObjectKey(id, job.id), bytes: 2048 };
      await tx`delete from public.workspaces where id = ${id}`;
      expect(await queued(tx, file.key)).toBe(true);
      // Our storage had nothing under that key yet, and then the file arrives.
      await tx`delete from private.files_to_delete where key = ${file.key}`;
      expect(await finishDataExport(tx, job, file, later(1))).toBe(false);
      expect(await queued(tx, file.key)).toBe(true);
      expect(await failDataExport(tx, job, later(1))).toBe(false);
    });
  });
});

describe('what goes into it', () => {
  it('is everything the workspace tracks, and the reports that went out', async () => {
    await inTest(async (tx) => {
      const { owner, id } = await agency(tx);
      const { projectId, rivalBrandId } = await fillWorkspace(tx, owner, id);
      await tx`insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
               values (${id}, ${projectId}, 'PipeLoop Mini', 'rival', ${rivalBrandId})`;
      const other = await createWorkspace(tx, await createUser(tx, 'other'), 'agency', 'Rival Agency');
      await fillAudit(tx, other.id);
      // An audit has a project of its own, which is not one the workspace tracks.
      await fillAudit(tx, id, { domain: 'sundial.in' });
      await fillAudit(tx, id, { domain: 'unfinished.in', state: 'collecting' });
      const project = { workspaceId: id, projectId };
      await fillReport(tx, project, { from: '2026-10-01' });
      await tx`update public.client_reports set state = 'released', released_at = now(), pdf_state = 'pending',
                 pdf_key = 'reports/clients/old.pdf' where project_id = ${projectId}`;
      await fillReport(tx, project);

      const projects = await exportedProjects(tx, id);
      expect(projects).toHaveLength(1);
      expect(projects[0]).toMatchObject({
        brand: 'Corvana CRM',
        names: expect.arrayContaining(['Corvana', 'कोर्वाना']) as unknown,
        rivals: ['PipeLoop'],
        market: 'IN',
        language: 'en',
        status: 'active',
      });
      const reports = await exportedReports(tx, id);
      expect(reports.map(({ kind, domain }) => [kind, domain]).sort()).toEqual([
        ['audit', 'sundial.in'],
        ['monthly', null],
      ]);
      // October's, whose PDF is being printed again; November's still waits for its approval.
      expect(reports.find(({ kind }) => kind === 'monthly')).toMatchObject({
        brand: 'Corvana CRM',
        first_day: '2026-10-01',
        last_day: '2026-10-31',
        pdf_key: null,
      });
    });
  });
});
