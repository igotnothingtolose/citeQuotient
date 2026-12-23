import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { projectForExtraction } from '../src/pipeline';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillAudit,
  fillExtraction,
  fillPipeline,
  fillWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 11's decisions about names (sections 4.3 to 4.6; F4-07, F4-08, F4-09, F4-12): a project's
// ignore list and the founders' global one, adding a rival from the queue or from a checked website,
// the limit of 5, and the day the rivals changed. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const RLS = /row-level security/;
const DENIED = /permission denied/;

/** A workspace with one project tracking Corvana and PipeLoop; `answered` gives it an extraction. */
async function customer(tx: Tx, name: string, { answered = true } = {}) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', `${name} agency`);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  if (answered) {
    await fillExtraction(tx, ws.id, rows, await fillPipeline(tx, ws.id, rows));
    // The label fillExtraction adds filed a request of its own.
    await tx`delete from public.extraction_recomputes where project_id = ${rows.projectId}`;
  }
  return { user, ws, rows };
}
type Customer = Awaited<ReturnType<typeof customer>>;

const reasons = async (tx: Tx, projectId: string): Promise<string[][]> =>
  (
    await tx<{ reasons: string[] }[]>`
      select reasons from public.extraction_recomputes where project_id = ${projectId} order by id`
  ).map((row) => row.reasons);

const ignore = (tx: Tx, c: Customer, name: string, reason: 'not_a_brand' | 'not_tracked' = 'not_a_brand') =>
  asUser(
    tx,
    c.user,
    (as) => as`insert into public.ignored_names (workspace_id, project_id, name, reason)
               values (${c.ws.id}, ${c.rows.projectId}, ${name}, ${reason})`,
  );

const addRival = async (
  tx: Tx,
  user: TestUser,
  projectId: string,
  name: string,
  requestId: string | null = null,
  aliases: unknown = null,
): Promise<string> => {
  const [row] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      select public.add_rival(${projectId}, ${name}, ${requestId},
                              ${aliases === null ? null : as.json(aliases as Parameters<Tx['json']>[0])}) as id`,
  );
  return row!.id;
};

/** A rival's website as the worker answers a check it accepted (step 07). */
async function checkedRival(
  tx: Tx,
  c: Customer,
  host: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const result = {
    kind: 'rival',
    input: host,
    host,
    finalHost: host,
    path: null,
    status: 'live',
    verdict: 'ok',
    checkedAt: '2026-12-22T09:00:00.000Z',
    ...extra,
  };
  const [row] = await tx<{ id: string }[]>`
    insert into public.setup_requests (workspace_id, kind, input, state, result, requested_by, started_at, finished_at)
    values (${c.ws.id}, 'rival', ${host}, 'done', ${tx.json(result)}, ${c.user.id}, now(), now())
    returning id`;
  return row!.id;
}

const changes = (tx: Tx, c: Customer) =>
  asUser(
    tx,
    c.user,
    (as) => as<{ name: string; change: string }[]>`
      select name, change from public.rival_changes where project_id = ${c.rows.projectId} order by id`,
  );

describe('a project’s ignored names (F4-07, F4-08)', () => {
  it('belong to its members, once each, and reach past answers when they change', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      await ignore(tx, alice, 'SaaSReviewHub');
      expect(await reasons(tx, alice.rows.projectId)).toEqual([['ignored_names']]);
      expect(await reasons(tx, bob.rows.projectId)).toEqual([]);
      await expect(ignore(tx, alice, 'saasreviewhub', 'not_tracked')).rejects.toThrow(
        /ignored_names_project_name_key/,
      );
      // The same name in another project is that project's own decision.
      await ignore(tx, bob, 'SaaSReviewHub', 'not_tracked');
      expect(await asUser(tx, alice.user, (as) => as`select name, reason from public.ignored_names`)).toEqual(
        [{ name: 'SaaSReviewHub', reason: 'not_a_brand' }],
      );
      await expect(ignore(tx, { ...alice, ws: bob.ws, rows: bob.rows }, 'Taken')).rejects.toThrow(RLS);

      // Putting a name back asks for a recompute too.
      await tx`update public.extraction_recomputes set started_at = now() where project_id = ${alice.rows.projectId}`;
      const removed = await asUser(
        tx,
        alice.user,
        (as) => as`delete from public.ignored_names where name = 'SaaSReviewHub'`,
      );
      expect(removed.count).toBe(1);
      expect(await reasons(tx, alice.rows.projectId)).toEqual([['ignored_names'], ['ignored_names']]);
    });
  });

  it('are what extraction leaves out, with the global list’s', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await ignore(tx, alice, 'Orbitly', 'not_tracked');
      await ignore(tx, alice, 'Lead scoring');
      const project = await projectForExtraction(tx, alice.rows.projectId);
      expect(project!.ignored).toEqual(
        expect.arrayContaining([
          { name: 'Orbitly', notABrand: false },
          { name: 'Lead scoring', notABrand: true },
          { name: 'G2', notABrand: true },
          { name: 'Flipkart', notABrand: true },
          { name: 'CRM software', notABrand: true },
        ]),
      );
    });
  });
});

describe('the global ignore list (F4-08)', () => {
  it('is the founders’ to change, and a change reaches every tracked project with answers', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const fresh = await customer(tx, 'carol', { answered: false });
      const audit = await fillAudit(tx, alice.ws.id, { createdBy: alice.user.id });
      const founder = await createUser(tx, 'founder');
      await tx`insert into public.platform_admins (user_id, note) values (${founder.id}, 'test')`;
      const add = (user: TestUser) =>
        asUser(
          tx,
          user,
          (as) =>
            as`insert into public.global_ignored_names (name, kind) values ('SaaSReviewHub', 'publisher')`,
        );

      // A customer neither reads nor changes it.
      expect(await asUser(tx, alice.user, (as) => as`select id from public.global_ignored_names`)).toEqual(
        [],
      );
      await expect(add(alice.user)).rejects.toThrow(RLS);
      const removed = await asUser(tx, alice.user, (as) => as`delete from public.global_ignored_names`);
      expect(removed.count).toBe(0);

      // What the founders' card on /admin runs: a name once, whatever its case.
      await add(founder);
      const listed = await asUser(
        tx,
        founder,
        (as) =>
          as`select name, kind from public.global_ignored_names where name in ('G2', 'SaaSReviewHub') order by name`,
      );
      expect(listed).toEqual([
        { name: 'G2', kind: 'publisher' },
        { name: 'SaaSReviewHub', kind: 'publisher' },
      ]);
      await expect(
        asUser(
          tx,
          founder,
          (as) =>
            as`insert into public.global_ignored_names (name, kind) values ('saasreviewhub', 'generic')`,
        ),
      ).rejects.toThrow('global_ignored_names_name_key');
      for (const { rows } of [alice, bob])
        expect(await reasons(tx, rows.projectId)).toEqual([['global_ignored_names']]);
      expect(await reasons(tx, fresh.rows.projectId)).toEqual([]);
      expect(await reasons(tx, audit.projectId)).toEqual([]);
      for (const { rows } of [alice, bob])
        expect((await projectForExtraction(tx, rows.projectId))!.ignored).toContainEqual({
          name: 'SaaSReviewHub',
          notABrand: true,
        });

      // A second change joins the request that is still waiting.
      const taken = await asUser(
        tx,
        founder,
        (as) => as`delete from public.global_ignored_names where name = 'SaaSReviewHub' returning name`,
      );
      expect(taken).toEqual([{ name: 'SaaSReviewHub' }]);
      expect(await reasons(tx, alice.rows.projectId)).toEqual([['global_ignored_names']]);
    });
  });
});

describe('adding a rival (F4-07, F8-03)', () => {
  it('takes a name from the queue, which is then no longer ignored', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      await ignore(tx, alice, 'ledgerly', 'not_tracked');
      const id = await addRival(tx, alice.user, alice.rows.projectId, '  Ledgerly ');
      expect(
        await tx`select name, role, source, parent_brand_id from public.brands where id = ${id}`,
      ).toEqual([{ name: 'Ledgerly', role: 'rival', source: 'answers', parent_brand_id: null }]);
      expect(await tx`select id from public.rival_domains where brand_id = ${id}`).toEqual([]);
      expect(
        await tx`select id from public.ignored_names where project_id = ${alice.rows.projectId}`,
      ).toEqual([]);
      expect(await reasons(tx, alice.rows.projectId)).toEqual([['ignored_names', 'brands']]);
      expect(await changes(tx, alice)).toEqual([{ name: 'Ledgerly', change: 'added' }]);
    });
  });

  it('takes a website only from an accepted check, at once or later', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const { projectId } = alice.rows;
      const site = await checkedRival(tx, alice, 'brisklycrm.com', { path: '/crm' });
      const briskly = await addRival(tx, alice.user, projectId, 'Briskly', site, [
        { alias: 'Briskly CRM' },
        { alias: 'ब्रिस्कली' },
      ]);
      expect(
        await tx`select domain, product_path from public.rival_domains where brand_id = ${briskly}`,
      ).toEqual([{ domain: 'brisklycrm.com', product_path: '/crm' }]);
      expect(
        await tx`select alias, script from public.brand_aliases where brand_id = ${briskly} order by script`,
      ).toEqual([
        { alias: 'Briskly CRM', script: 'latin' },
        { alias: 'ब्रिस्कली', script: 'devanagari' },
      ]);
      expect(await tx`select source from public.brands where id = ${briskly}`).toEqual([{ source: 'user' }]);

      const siteFor = (user: TestUser, brandId: string, requestId: string) =>
        asUser(tx, user, (as) => as`select public.add_rival_site(${brandId}, ${requestId})`);
      const ledgerly = await addRival(tx, alice.user, projectId, 'Ledgerly');
      await siteFor(alice.user, ledgerly, await checkedRival(tx, alice, 'ledgerly.io'));
      expect(await tx`select domain from public.rival_domains where brand_id = ${ledgerly}`).toEqual([
        { domain: 'ledgerly.io' },
      ]);

      // Refused: a check that failed, another workspace's check, the client's own site, a rival's.
      const other = await addRival(tx, alice.user, projectId, 'Orbitly');
      const blocked = await checkedRival(tx, alice, 'orbitly.com', { verdict: 'blocked' });
      const theirs = await checkedRival(tx, bob, 'orbitly.com');
      const own = await checkedRival(tx, alice, 'corvana.com');
      const taken = await checkedRival(tx, alice, 'pipeloop.com');
      expect((await refusal(siteFor(alice.user, other, blocked))).hint).toBe('setup_unchecked');
      expect((await refusal(siteFor(alice.user, other, theirs))).hint).toBe('setup_unchecked');
      expect((await refusal(siteFor(alice.user, other, own))).hint).toBe('rival_site_own');
      expect((await refusal(siteFor(alice.user, other, taken))).hint).toBe('rival_site_taken');
      expect((await refusal(siteFor(bob.user, other, theirs))).hint).toBe('not_member');
      expect((await refusal(addRival(tx, alice.user, projectId, 'Corvana Two', own))).hint).toBe(
        'rival_site_own',
      );
      // Refused whole: the rival itself was not added either.
      expect(
        await tx`select id from public.brands where project_id = ${projectId} and name = 'Corvana Two'`,
      ).toEqual([]);
    });
  });

  it('refuses a name a brand of the project already goes by, a blank one, and other people’s projects', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const bob = await customer(tx, 'bob');
      const { projectId, rivalBrandId } = alice.rows;
      await tx`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
               values (${alice.ws.id}, ${rivalBrandId}, 'PipeLoop CRM', 'latin')`;
      expect(await refusal(addRival(tx, alice.user, projectId, 'pipeloop crm'))).toMatchObject({
        hint: 'brand_name_taken',
        detail: { brand: 'PipeLoop' },
      });
      expect(await refusal(addRival(tx, alice.user, projectId, 'CORVANA'))).toMatchObject({
        hint: 'brand_name_taken',
        detail: { brand: 'Corvana' },
      });
      expect((await refusal(addRival(tx, alice.user, projectId, '   '))).hint).toBe('brand_name');
      expect((await refusal(addRival(tx, alice.user, projectId, 'x'.repeat(121)))).hint).toBe('brand_name');
      expect((await refusal(addRival(tx, bob.user, projectId, 'Ledgerly'))).hint).toBe('not_member');
      const audit = await fillAudit(tx, alice.ws.id, { createdBy: alice.user.id });
      expect((await refusal(addRival(tx, alice.user, audit.projectId, 'Ledgerly'))).hint).toBe('not_member');
    });
  });

  it('stops at 5 rivals, however a person adds them, not counting imported ones', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice');
      const { projectId, rivalBrandId } = alice.rows;
      // The CRM demo project holds 22 rivals from a file (S03-10): its queue can still be worked.
      for (const name of ['Zoho CRM', 'Freshsales', 'HubSpot', 'TeleCRM', 'Kylas', 'Bigin'])
        await tx`insert into public.brands (workspace_id, project_id, name, role, source)
                 values (${alice.ws.id}, ${projectId}, ${name}, 'rival', 'import')`;
      for (const name of ['Briskly', 'Salesmint', 'Ledgerly'])
        await addRival(tx, alice.user, projectId, name);
      const insert = (name: string, parent: string | null = null) =>
        asUser(
          tx,
          alice.user,
          (as) => as<{ id: string }[]>`
            insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
            values (${alice.ws.id}, ${projectId}, ${name}, 'rival', ${parent}) returning id`,
        );
      const [fifth] = await insert('Orbitly');
      expect((await refusal(insert('Dealhive'))).hint).toBe('rival_limit');
      expect((await refusal(addRival(tx, alice.user, projectId, 'Dealhive'))).hint).toBe('rival_limit');
      // A product kept apart under its brand is not a sixth rival, until somebody makes it one.
      const [desk] = await insert('PipeLoop Desk', rivalBrandId);
      const promote = (id: string) =>
        asUser(tx, alice.user, (as) => as`update public.brands set parent_brand_id = null where id = ${id}`);
      expect((await refusal(promote(desk!.id))).hint).toBe('rival_limit');
      await asUser(tx, alice.user, (as) => as`delete from public.brands where id = ${fifth!.id}`);
      await promote(desk!.id);
      expect((await refusal(insert('Dealhive'))).hint).toBe('rival_limit');
    });
  });
});

describe('the day the rivals changed (F4-09, F4-12)', () => {
  it('is marked once the project has answers: added, removed, and a rival made a product', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', { answered: false });
      const bob = await customer(tx, 'bob');
      const { projectId, rivalBrandId } = alice.rows;
      // Setup and everything before the first answer leaves no mark.
      const early = await addRival(tx, alice.user, projectId, 'Briskly');
      expect(await changes(tx, alice)).toEqual([]);

      await fillExtraction(tx, alice.ws.id, alice.rows, await fillPipeline(tx, alice.ws.id, alice.rows));
      const ledgerly = await addRival(tx, alice.user, projectId, 'Ledgerly');
      await asUser(tx, alice.user, (as) => as`delete from public.brands where id = ${early}`);
      await asUser(
        tx,
        alice.user,
        (as) => as`update public.brands set parent_brand_id = ${rivalBrandId} where id = ${ledgerly}`,
      );
      // Neither a product nor a new name of a rival changes the list.
      await asUser(
        tx,
        alice.user,
        (as) => as`insert into public.brands (workspace_id, project_id, name, role, parent_brand_id)
                   values (${alice.ws.id}, ${projectId}, 'Corvana Desk', 'client', ${alice.rows.clientBrandId})`,
      );
      await asUser(
        tx,
        alice.user,
        (as) => as`update public.brands set name = 'PipeLoop CRM' where id = ${rivalBrandId}`,
      );
      expect(await changes(tx, alice)).toEqual([
        { name: 'Ledgerly', change: 'added' },
        { name: 'Briskly', change: 'removed' },
        { name: 'Ledgerly', change: 'removed' },
      ]);

      // Another workspace sees none of it, and nobody writes one by hand.
      expect(
        await asUser(
          tx,
          bob.user,
          (as) => as`select id from public.rival_changes where project_id = ${projectId}`,
        ),
      ).toEqual([]);
      await expect(
        asUser(
          tx,
          alice.user,
          (as) => as`insert into public.rival_changes (workspace_id, project_id, name, change)
                     values (${alice.ws.id}, ${projectId}, 'Forged', 'added')`,
        ),
      ).rejects.toThrow(DENIED);

      // Deleting the project takes its marks along and writes no new ones.
      await tx`delete from public.projects where id = ${projectId}`;
      expect(await tx`select id from public.rival_changes where project_id = ${projectId}`).toEqual([]);
    });
  });
});
