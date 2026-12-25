import { randomUUID } from 'node:crypto';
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
  fillGrownQueue,
  fillSetup,
  fillSuggestion,
  inRolledBackTransaction,
  type TestUser,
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

/** Requests a local database already holds are set aside for this transaction: the first thing it does. */
async function setAside(tx: Tx): Promise<void> {
  // What other suites commit from here on stays out of its sight.
  await tx`set transaction isolation level repeatable read`;
  await tx`update public.setup_requests set state = 'failed', finished_at = now() where state in ('pending', 'running')`;
}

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

  it('keeps to its limit when the queue has grown since Postgres last counted it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await setAside(tx);
      const { priya, ws } = await team(tx);
      const ids = await fillGrownQueue(
        tx,
        'setup_requests',
        (id) => tx`
          insert into public.setup_requests (id, workspace_id, kind, input, requested_by)
          values (${id}, ${ws.id}, 'domain', 'corvana.com', ${priya.id})`,
      );
      const now = await dbNow(tx);
      const round = async () => (await claimSetupRequests(tx, now, 2)).map((request) => request.id);
      expect([await round(), await round(), await round()]).toEqual([
        ids.slice(0, 2),
        ids.slice(2, 4),
        ids.slice(4),
      ]);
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

// Saving guided setup (section 4.2; F8-02 to F8-06, F8-08): create_project_setup copies each domain
// and rival from the worker's accepted check, never from the browser, and saves everything else as
// the person confirmed it, in one transaction that the plan's limits can refuse whole.

/** A domain or rival check as the worker answers it (`SiteCheck` in @cq/onboarding). */
function siteCheck(kind: 'domain' | 'rival', input: string, extra: Record<string, unknown> = {}) {
  const [host = input, ...rest] = input.split('/');
  return {
    version: 1,
    kind,
    input,
    host,
    checkedHost: host,
    path: kind === 'rival' && rest.length > 0 ? `/${rest.join('/')}` : null,
    problem: null,
    network: null,
    dns: 'resolves',
    suggestion: null,
    https: 'ok',
    httpStatus: 200,
    reason: null,
    finalUrl: `https://www.${host}/`,
    finalHost: host,
    title: 'Corvana CRM | Sales software for growing teams',
    content: 'real',
    signal: null,
    status: 'live',
    verdict: 'ok',
    checkedAt: '2026-12-16T10:00:00.000Z',
    ...extra,
  };
}

/** A check the person filed and the worker answered: its id. */
async function checkedSite(
  tx: Tx,
  user: TestUser,
  workspaceId: string,
  kind: 'domain' | 'rival',
  input: string,
  result: Record<string, unknown> | null = siteCheck(kind, input),
): Promise<string> {
  const [row] = await asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      insert into public.setup_requests (workspace_id, kind, input) values (${workspaceId}, ${kind}, ${input})
      returning id`,
  );
  if (result)
    await tx`update public.setup_requests
             set state = 'done', result = ${tx.json(result as never)}, started_at = now(), finished_at = now()
             where id = ${row!.id}`;
  return row!.id;
}

/** create_project_setup as the person calls it through the Data API. */
async function saveSetup(tx: Tx, user: TestUser, workspaceId: string, setup: unknown): Promise<string> {
  const [row] = await asUser(
    tx,
    user,
    (as) =>
      as<
        { id: string }[]
      >`select public.create_project_setup(${workspaceId}, ${as.json(setup as never)}) as id`,
  );
  return row!.id;
}

/** The refusal hint a call meets; throws if it succeeds. */
async function refusedWith(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    const { hint } = error as { hint?: string };
    if (!hint) throw error;
    return hint;
  }
  throw new Error('The call was not refused');
}

const prompt = (text: string, extra: Record<string, unknown> = {}) => ({
  text,
  intent: 'discovery',
  language: 'en',
  schedule: 'weekly',
  is_branded: false,
  ...extra,
});

describe('saving guided setup (create_project_setup)', () => {
  it('saves the project with its checked domains and rivals, and what the person confirmed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { arjun, ws } = await team(tx);
      const main = await checkedSite(tx, arjun, ws.id, 'domain', 'corvana.com');
      // A country site behind robots.txt was not read: it is saved as not checked (SP-35).
      const country = await checkedSite(
        tx,
        arjun,
        ws.id,
        'domain',
        'corvana.in',
        siteCheck('domain', 'corvana.in', {
          status: 'robots',
          verdict: 'warn',
          https: 'robots',
          finalHost: 'corvana.in',
        }),
      );
      const rival = await checkedSite(tx, arjun, ws.id, 'rival', 'rivalco.com/crm');
      const projectId = await saveSetup(tx, arjun, ws.id, {
        brand_name: ' Corvana CRM ',
        market: 'IN',
        language: 'en',
        domains: [{ request_id: main }, { request_id: country }],
        aliases: [
          { alias: 'Corvana', match_case: false, context_words: [] },
          { alias: 'कोर्वाना', match_case: false, context_words: [] },
          { alias: 'Corvana', match_case: true, context_words: [] },
        ],
        rivals: [
          {
            name: 'Rivalco',
            request_id: rival,
            aliases: [{ alias: 'Rival', match_case: true, context_words: ['CRM', ' crm ', 'Sales'] }],
          },
        ],
        facts: [
          {
            field: 'price',
            value: '₹1,499 a month',
            source: 'website',
            source_url: 'https://www.corvana.com/pricing',
          },
          { field: 'location', value: 'Pune', source: 'user', source_url: 'https://www.corvana.com/' },
        ],
        prompts: [
          prompt('best CRM software in India'),
          prompt('Is Corvana good?', { intent: 'brand', is_branded: true, schedule: 'daily' }),
        ],
      });

      const [project] = await tx`select workspace_id, brand_name, market, language, status
                                 from public.projects where id = ${projectId}`;
      expect(project).toEqual({
        workspace_id: ws.id,
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        status: 'active',
      });
      expect(
        await tx`select domain, is_primary, final_domain, check_status, checked_at
                 from public.project_domains where project_id = ${projectId} order by is_primary desc`,
      ).toEqual([
        {
          domain: 'corvana.com',
          is_primary: true,
          final_domain: 'corvana.com',
          check_status: 'live',
          checked_at: new Date('2026-12-16T10:00:00.000Z'),
        },
        {
          domain: 'corvana.in',
          is_primary: false,
          final_domain: 'corvana.in',
          check_status: 'not_checked',
          checked_at: new Date('2026-12-16T10:00:00.000Z'),
        },
      ]);
      const brands = await tx<{ id: string; name: string; role: string; source: string }[]>`
        select id, name, role, source from public.brands where project_id = ${projectId} order by role`;
      expect(brands.map(({ name, role, source }) => [name, role, source])).toEqual([
        ['Corvana CRM', 'client', 'user'],
        ['Rivalco', 'rival', 'user'],
      ]);
      const [client, rivalBrand] = brands;
      expect(
        await tx`select alias, script, match_case, context_words from public.brand_aliases
                 where brand_id = ${client!.id} order by alias collate "C"`,
      ).toEqual([
        // The same alias twice is saved once.
        { alias: 'Corvana', script: 'latin', match_case: false, context_words: [] },
        { alias: 'कोर्वाना', script: 'devanagari', match_case: false, context_words: [] },
      ]);
      expect(
        await tx`select alias, match_case, context_words from public.brand_aliases where brand_id = ${rivalBrand!.id}`,
      ).toEqual([{ alias: 'Rival', match_case: true, context_words: ['crm', 'sales'] }]);
      expect(
        await tx`select domain, product_path from public.rival_domains where brand_id = ${rivalBrand!.id}`,
      ).toEqual([{ domain: 'rivalco.com', product_path: '/crm' }]);
      expect(
        await tx`select field, value, source, source_url, confirmed_at is not null as confirmed
                 from public.facts where project_id = ${projectId} order by field::text`,
      ).toEqual([
        // The person's own fact keeps no page.
        { field: 'location', value: 'Pune', source: 'user', source_url: null, confirmed: true },
        {
          field: 'price',
          value: '₹1,499 a month',
          source: 'website',
          source_url: 'https://www.corvana.com/pricing',
          confirmed: true,
        },
      ]);
      expect(
        await tx`select text, intent, language, country, schedule, status, is_branded
                 from public.prompts where project_id = ${projectId} order by text collate "C"`,
      ).toEqual([
        {
          text: 'Is Corvana good?',
          intent: 'brand',
          language: 'en',
          country: 'IN',
          schedule: 'daily',
          status: 'active',
          is_branded: true,
        },
        {
          text: 'best CRM software in India',
          intent: 'discovery',
          language: 'en',
          country: 'IN',
          schedule: 'weekly',
          status: 'active',
          is_branded: false,
        },
      ]);
    });
  });

  it('saves a site only on its accepted check: not blocked, not pending, not another workspace’s', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { arjun, tom, ws, other } = await team(tx);
      const setup = (request: string, rivalRequest?: string) => ({
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        domains: [{ request_id: request }],
        rivals: rivalRequest ? [{ name: 'Rivalco', request_id: rivalRequest, aliases: [] }] : [],
      });
      const parked = await checkedSite(
        tx,
        arjun,
        ws.id,
        'domain',
        'halvora.com',
        siteCheck('domain', 'halvora.com', { status: 'parked', verdict: 'blocked' }),
      );
      const pending = await checkedSite(tx, arjun, ws.id, 'domain', 'corvana.com', null);
      const theirs = await checkedSite(tx, tom, other.id, 'domain', 'corvana.com');
      const live = await checkedSite(tx, arjun, ws.id, 'domain', 'corvana.com');
      const rivalAsDomain = await checkedSite(tx, arjun, ws.id, 'rival', 'rivalco.com');
      for (const request of [parked, pending, theirs, rivalAsDomain, 'corvana.com', randomUUID()]) {
        expect(await refusedWith(saveSetup(tx, arjun, ws.id, setup(request)))).toBe('setup_unchecked');
      }
      // A domain check does not stand in for a rival's.
      expect(await refusedWith(saveSetup(tx, arjun, ws.id, setup(live, live)))).toBe('setup_unchecked');
      // Nothing was saved by the refused calls.
      expect(await tx`select id from public.projects where workspace_id = ${ws.id}`).toEqual([]);
    });
  });

  it('refuses a setup that is incomplete, and anyone outside the workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { arjun, tom, ws } = await team(tx);
      const live = await checkedSite(tx, arjun, ws.id, 'domain', 'corvana.com');
      const good = {
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        domains: [{ request_id: live }],
      };
      for (const bad of [
        [],
        { ...good, market: 'FR' },
        { ...good, language: 'fr' },
        { ...good, domains: [] },
        { ...good, domains: 'corvana.com' },
        { ...good, prompts: Array.from({ length: 301 }, (_, index) => prompt(`question ${index}`)) },
      ]) {
        expect(await refusedWith(saveSetup(tx, arjun, ws.id, bad))).toBe('setup_invalid');
      }
      expect(await refusedWith(saveSetup(tx, tom, ws.id, good))).toBe('not_member');
      await expect(
        asAnon(tx, (as) => as`select public.create_project_setup(${ws.id}, ${as.json(good)})`),
      ).rejects.toThrow(/permission denied/);
    });
  });

  it('holds to the plan’s limits, refusing the whole setup (F8-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'nadia');
      const ws = await createWorkspace(tx, owner, 'agency', 'Lakeview Media', 'starter');
      const live = await checkedSite(tx, owner, ws.id, 'domain', 'corvana.com');
      const base = {
        brand_name: 'Corvana CRM',
        market: 'IN',
        language: 'en',
        domains: [{ request_id: live }],
      };
      // Agency Starter: 100 prompts, none daily.
      const many = Array.from({ length: 101 }, (_, index) => prompt(`best crm question ${index}`));
      expect(await refusedWith(saveSetup(tx, owner, ws.id, { ...base, prompts: many }))).toBe(
        'limit_prompts',
      );
      expect(
        await refusedWith(
          saveSetup(tx, owner, ws.id, { ...base, prompts: [prompt('best crm', { schedule: 'daily' })] }),
        ),
      ).toBe('limit_daily_prompts');
      expect(await tx`select id from public.projects where workspace_id = ${ws.id}`).toEqual([]);
      for (let n = 0; n < 5; n += 1)
        await saveSetup(tx, owner, ws.id, { ...base, brand_name: `Client ${n}` });
      expect(await refusedWith(saveSetup(tx, owner, ws.id, base))).toBe('limit_projects');
    });
  });

  it('gives a brand workspace one project', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'meera');
      const ws = await createWorkspace(tx, owner, 'brand', 'Plum', 'brand');
      const live = await checkedSite(tx, owner, ws.id, 'domain', 'plumgoodness.com');
      const setup = { brand_name: 'Plum', market: 'IN', language: 'en', domains: [{ request_id: live }] };
      await saveSetup(tx, owner, ws.id, setup);
      expect(await refusedWith(saveSetup(tx, owner, ws.id, setup))).toBe('brand_workspace_has_project');
    });
  });
});
