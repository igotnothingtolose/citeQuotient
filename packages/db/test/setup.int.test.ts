import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claimSetupRequests,
  failSetupRequest,
  finishSetupRequest,
  forgetSetupRequests,
  retrySetupRequest,
  SETUP_MAX_ATTEMPTS,
  SETUP_STALE_MS,
} from '../src/pipeline/setup';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillSetup,
  fillSuggestion,
  inRolledBackTransaction,
  type Tx,
} from './support';

// Step 07's guided-setup requests (section 4.2; F8-02 to F8-05, F8-17): members file domain and
// rival checks, and alias and facts suggestions, for their workspace with their own session and read
// the worker's answers; only the worker writes them. Checked in SQL with each person's JWT claims.
// Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** The transaction's own now(), which the requests' created_at holds. */
async function dbNow(tx: Tx): Promise<Date> {
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  return row!.now;
}

/** Requests a local database already holds are set aside for this transaction. */
const setAside = (tx: Tx) =>
  tx`update public.setup_requests set state = 'failed', finished_at = now() where state in ('pending', 'running')`;

async function team(tx: Tx) {
  const priya = await createUser(tx, 'priya');
  const arjun = await createUser(tx, 'arjun');
  const tom = await createUser(tx, 'tom');
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital');
  await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${arjun.id}, 'member')`;
  const other = await createWorkspace(tx, tom, 'brand', 'Brindle Pet Foods');
  return { priya, arjun, tom, ws, other };
}

describe('who files and reads guided setup’s checks', () => {
  it('lets a member file a check, which the workspace’s members read and no one else does', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, arjun, tom, ws } = await team(tx);
      const id = await fillSetup(tx, arjun, ws.id, 'rivalco.com/crm');
      const [row] =
        await tx`select kind, input, state, result, requested_by, attempts from public.setup_requests
                             where id = ${id}`;
      expect(row).toEqual({
        kind: 'domain',
        input: 'rivalco.com/crm',
        state: 'pending',
        result: null,
        requested_by: arjun.id,
        attempts: 0,
      });
      expect(await asUser(tx, priya, (as) => as`select id from public.setup_requests`)).toEqual([{ id }]);
      expect(
        await asUser(tx, tom, (as) => as`select id from public.setup_requests where id = ${id}`),
      ).toEqual([]);
      await expect(asAnon(tx, (as) => as`select id from public.setup_requests`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('leaves the state, the result and who filed it to the worker', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, arjun, ws } = await team(tx);
      const id = await fillSetup(tx, priya, ws.id);
      for (const statement of [
        (as: Tx) => as`insert into public.setup_requests (workspace_id, kind, input, state, result)
                       values (${ws.id}, 'domain', 'corvana.com', 'done', '{}')`,
        (as: Tx) => as`insert into public.setup_requests (workspace_id, kind, input, requested_by)
                       values (${ws.id}, 'domain', 'corvana.com', ${arjun.id})`,
        (as: Tx) => as`update public.setup_requests set state = 'done', result = '{}' where id = ${id}`,
        (as: Tx) => as`update public.setup_requests set input = 'halvora.com' where id = ${id}`,
        (as: Tx) => as`delete from public.setup_requests where id = ${id}`,
      ]) {
        await expect(asUser(tx, priya, statement)).rejects.toThrow(/permission denied/);
      }
    });
  });

  it('refuses a check for another workspace, and input that is empty or too long', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws, other } = await team(tx);
      await expect(fillSetup(tx, priya, other.id)).rejects.toThrow(/row-level security/);
      await expect(fillSetup(tx, priya, ws.id, '')).rejects.toThrow(/setup_requests_input_length/);
      await expect(fillSetup(tx, priya, ws.id, 'a'.repeat(501))).rejects.toThrow(
        /setup_requests_input_length/,
      );
    });
  });

  it('lets one person file 60 checks an hour, across their workspaces', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, arjun, ws } = await team(tx);
      const second = await createWorkspace(tx, priya, 'agency', 'Northlight Labs');
      for (let i = 0; i < 59; i++)
        await fillSetup(tx, priya, i % 2 === 0 ? ws.id : second.id, `site-${i}.com`);
      await fillSetup(tx, priya, second.id, 'site-59.com');
      const refusal = await fillSetup(tx, priya, ws.id, 'site-60.com').then(
        () => null,
        (error: { hint?: string; detail?: string }) => error,
      );
      expect(refusal?.hint).toBe('setup_rate');
      expect(JSON.parse(refusal?.detail ?? '{}')).toEqual({ limit: 60, minutes: 60 });
      // Another person in the same workspace has their own hour.
      await fillSetup(tx, arjun, ws.id, 'site-61.com');
      // Checks older than an hour no longer count.
      await tx`update public.setup_requests set created_at = now() - interval '61 minutes' where requested_by = ${priya.id}`;
      await fillSetup(tx, priya, ws.id, 'site-62.com');
      // The worker and the founders' tools are not limited.
      await tx`insert into public.setup_requests (workspace_id, kind, input, requested_by)
               select ${ws.id}::uuid, 'domain', 'seeded-' || n || '.com', ${priya.id}::uuid
               from generate_series(1, 70) n`;
    });
  });
});

describe('the setup job’s queue (section 4.2)', () => {
  it('takes the waiting checks oldest first, a few at a time, and stores each answer', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, ws } = await team(tx);
      const ids: string[] = [];
      for (const input of ['corvana.com', 'rivalco.com/crm', 'instagram.com/corvana']) {
        ids.push(await fillSetup(tx, priya, ws.id, input));
        await tx`update public.setup_requests set created_at = now() + ${`${ids.length} seconds`}::interval
                 where id = ${ids.at(-1)!}`;
      }
      const now = await dbNow(tx);
      const first = await claimSetupRequests(tx, now, 2);
      expect(first.map((request) => [request.input, request.attempts])).toEqual([
        ['corvana.com', 1],
        ['rivalco.com/crm', 1],
      ]);
      expect(first[0]).toMatchObject({ id: ids[0], workspaceId: ws.id, kind: 'domain' });
      expect((await claimSetupRequests(tx, now, 5)).map((request) => request.id)).toEqual([ids[2]]);
      expect(await claimSetupRequests(tx, now, 5)).toEqual([]);

      expect(await finishSetupRequest(tx, ids[0]!, { verdict: 'ok' }, now)).toBe(true);
      // An answer arrives once: a second attempt that finishes late changes nothing.
      expect(await finishSetupRequest(tx, ids[0]!, { verdict: 'blocked' }, now)).toBe(false);
      const [done] = await asUser(
        tx,
        priya,
        (as) => as`select state, result, finished_at is not null as finished from public.setup_requests
                   where id = ${ids[0]!}`,
      );
      expect(done).toEqual({ state: 'done', result: { verdict: 'ok' }, finished: true });
      await expect(
        tx.savepoint((sp) => sp`update public.setup_requests set state = 'done' where id = ${ids[1]!}`),
      ).rejects.toThrow(/setup_requests_result/);
    });
  });

  it('puts a failed attempt back, takes a stalled one again, and gives up after three', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, ws } = await team(tx);
      const flaky = await fillSetup(tx, priya, ws.id, 'flaky.com');
      const now = await dbNow(tx);

      const [first] = await claimSetupRequests(tx, now, 5);
      await retrySetupRequest(tx, flaky);
      const [second] = await claimSetupRequests(tx, now, 5);
      expect([first?.attempts, second?.attempts]).toEqual([1, 2]);

      // A worker that stopped mid-check leaves it running: taken again once it is stale.
      expect(await claimSetupRequests(tx, new Date(now.getTime() + SETUP_STALE_MS - 1000), 5)).toEqual([]);
      const later = new Date(now.getTime() + SETUP_STALE_MS + 1000);
      const [third] = await claimSetupRequests(tx, later, 5);
      expect(third?.attempts).toBe(SETUP_MAX_ATTEMPTS);

      // Stalled after its last attempt: failed, so the screen stops waiting.
      const muchLater = new Date(later.getTime() + SETUP_STALE_MS + 1000);
      expect(await claimSetupRequests(tx, muchLater, 5)).toEqual([]);
      const [row] = await tx`select state, finished_at is not null as finished from public.setup_requests
                             where id = ${flaky}`;
      expect(row).toEqual({ state: 'failed', finished: true });

      const broken = await fillSetup(tx, priya, ws.id, 'broken.com');
      await claimSetupRequests(tx, muchLater, 5);
      await failSetupRequest(tx, broken, muchLater);
      const [failed] = await tx`select state from public.setup_requests where id = ${broken}`;
      expect(failed).toEqual({ state: 'failed' });
    });
  });

  it('forgets checks after 7 days', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, ws } = await team(tx);
      const old = await fillSetup(tx, priya, ws.id, 'old.com');
      const recent = await fillSetup(tx, priya, ws.id, 'recent.com');
      await tx`update public.setup_requests set created_at = now() - interval '8 days' where id = ${old}`;
      expect(await forgetSetupRequests(tx, await dbNow(tx))).toBeGreaterThanOrEqual(1);
      const left = await tx<
        { id: string }[]
      >`select id from public.setup_requests where id in (${old}, ${recent})`;
      expect(left).toEqual([{ id: recent }]);
    });
  });
});

describe('guided setup’s suggestions (F8-04, F8-05, F8-21)', () => {
  it('lets a member file alias and facts requests with what they ask about, which the worker reads', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, tom, ws } = await team(tx);
      const names = { names: ['Corvana', 'Corvana CRM'], category: 'CRM software' };
      const aliases = await fillSuggestion(tx, priya, ws.id, 'aliases', names);
      const facts = await fillSuggestion(tx, priya, ws.id, 'facts', { site: 'corvana.com' }, 'corvana.com');
      // Filed in one transaction, both would carry the same time and be taken in id order.
      await tx`update public.setup_requests set created_at = now() + interval '1 second' where id = ${facts}`;
      const claimed = await claimSetupRequests(tx, await dbNow(tx), 5);
      expect(claimed.map((request) => [request.id, request.kind, request.params])).toEqual([
        [aliases, 'aliases', names],
        [facts, 'facts', { site: 'corvana.com' }],
      ]);
      expect(
        await asUser(
          tx,
          tom,
          (as) => as`select id from public.setup_requests where id in (${aliases}, ${facts})`,
        ),
      ).toEqual([]);
    });
  });

  it('refuses params that are not an object, or too large', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws } = await team(tx);
      await expect(fillSuggestion(tx, priya, ws.id, 'aliases', ['Corvana'])).rejects.toThrow(
        /setup_requests_params/,
      );
      await expect(
        fillSuggestion(tx, priya, ws.id, 'aliases', { names: ['x'.repeat(8_000)] }),
      ).rejects.toThrow(/setup_requests_params/);
    });
  });

  it('meters the LLM calls of an answer for the workspace, each once', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, ws } = await team(tx);
      const id = await fillSuggestion(tx, priya, ws.id, 'aliases', { names: ['Corvana'] });
      const now = await dbNow(tx);
      await claimSetupRequests(tx, now, 5);
      const calls = [
        { costMicros: 1_900, source: `llm_call:setup:${id}:1:0` },
        { costMicros: 2_100, source: `llm_call:setup:${id}:1:1` },
      ];
      expect(await finishSetupRequest(tx, id, { kind: 'aliases' }, now, calls)).toBe(true);
      // A late second attempt's calls are metered too, under their own sources; a repeat is not.
      expect(await finishSetupRequest(tx, id, { kind: 'aliases' }, now, calls)).toBe(false);
      const usage = await tx`
        select workspace_id, project_id, kind, quantity, cost_micros::int as cost_micros, currency, source
        from public.usage_events
        where source like ${`llm_call:setup:${id}:%`} order by source`;
      expect(usage).toEqual(
        calls.map((call) => ({
          workspace_id: ws.id,
          project_id: null,
          kind: 'llm_call',
          quantity: 1,
          cost_micros: call.costMicros,
          currency: 'USD',
          source: call.source,
        })),
      );
    });
  });
});
