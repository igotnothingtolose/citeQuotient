import {
  readFactsResult,
  readNameChecksResult,
  readSiteCheck,
  siteCheckSummary,
  type DnsOutcome,
  type HomePageRead,
} from '@cq/onboarding';
import { DNS_FIXTURES, SITE_FIXTURES, type SiteFixtureHost } from '@cq/onboarding/testing';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillSetup,
  fillSuggestion,
  inRolledBackTransaction,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { SETUP_BATCH, setupJob } from '../src/setup/setup';
import { checkSite, type SiteCheckDeps, type SiteRequest } from '../src/setup/site-check';
import { checkNames, suggestFacts, type SuggestDeps } from '../src/setup/suggest';
import { quiet } from './harness';
import { ScriptedModel } from './scripted-model';

// The setup job against the database (step 07 section 4.2): checks filed as the web app files them,
// answered with DNS and home pages from the recorded fixtures, and read back as the screens read
// them. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const resolve = (host: string): Promise<DnsOutcome> =>
  Promise.resolve(DNS_FIXTURES[host] ? 'resolves' : 'unresolvable');

const recorded: Omit<SiteCheckDeps, 'now'> = {
  resolve,
  readHomePage: (url) => {
    const fixture = SITE_FIXTURES[new URL(url).hostname as SiteFixtureHost];
    if (!fixture) throw new Error(`no recorded page for ${url}`);
    return Promise.resolve(fixture.read);
  },
};

async function start(tx: Tx) {
  // What other suites commit from here on stays out of this transaction's sight.
  await tx`set transaction isolation level repeatable read`;
  // Checks a local database already holds are set aside for this transaction.
  await tx`update public.setup_requests set state = 'failed', finished_at = now() where state in ('pending', 'running')`;
  const [row] = await tx<{ now: Date }[]>`select now() as now`;
  let now = row!.now;
  const priya = await createUser(tx, 'priya');
  const ws = await createWorkspace(tx, priya, 'agency', 'Northlight Digital');
  return {
    priya,
    ws,
    now: () => now,
    later: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('setup-due', () => {
  it('answers the waiting checks, which the person who filed them reads as the screens do', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws, now } = await start(tx);
      const inputs = [
        'corvana.in',
        'halvora.com',
        'https://www.instagram.com/corvanacrm/',
        'rivalco.con',
        'shieldcart.in',
      ];
      for (const input of inputs) await fillSetup(tx, priya, ws.id, input);
      const job = setupJob({
        db: tx,
        checkSite: (request) => checkSite({ ...recorded, now }, request),
        now,
        log: quiet,
      });
      expect(await job()).toMatchObject({ claimed: SETUP_BATCH, done: SETUP_BATCH, failed: 0 });
      expect(await job()).toMatchObject({ claimed: 0, done: 0 });

      const rows = await asUser(
        tx,
        priya,
        (as) => as<{ input: string; state: string; result: unknown }[]>`
          select input, state, result from public.setup_requests where workspace_id = ${ws.id} order by created_at, id`,
      );
      const summaries = Object.fromEntries(
        rows.map((row) => {
          const check = readSiteCheck(row.result);
          return [row.input, [row.state, check?.verdict, check ? siteCheckSummary(check) : null]];
        }),
      );
      expect(summaries).toEqual({
        'corvana.in': ['done', 'ok', 'Checked'],
        'halvora.com': ['done', 'blocked', 'Parked page'],
        'https://www.instagram.com/corvanacrm/': ['done', 'blocked', 'Social profile: use the website'],
        'rivalco.con': ['done', 'blocked', 'Typo? rivalco.com'],
        'shieldcart.in': ['done', 'warn', 'Checked · bot protection'],
      });
    });
  });

  it('tries a check that fails again, three times in all, then marks it failed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws, now } = await start(tx);
      const id = await fillSetup(tx, priya, ws.id, 'corvana.com');
      const seen: SiteRequest[] = [];
      const job = setupJob({
        db: tx,
        checkSite: (request) => {
          seen.push(request);
          return Promise.reject(new Error('DNS server unreachable'));
        },
        now,
        log: quiet,
      });
      expect(await job()).toMatchObject({ claimed: 1, done: 0, failed: 0 });
      expect(await job()).toMatchObject({ claimed: 1, done: 0, failed: 0 });
      expect(await job()).toMatchObject({ claimed: 1, done: 0, failed: 1 });
      expect(await job()).toMatchObject({ claimed: 0 });
      expect(seen.map((request) => request.id)).toEqual([id, id, id]);
      const [row] = await tx`select state, result, attempts from public.setup_requests where id = ${id}`;
      expect(row).toEqual({ state: 'failed', result: null, attempts: 3 });
    });
  });
});

describe('setup-due’s suggestions (F8-04, F8-05)', () => {
  const home: HomePageRead = {
    status: 'ok',
    reason: null,
    method: 'own',
    httpStatus: 200,
    finalUrl: 'https://corvana.com/',
    title: 'Corvana CRM',
    text: 'Sales software for growing teams. Plans from ₹999 a month.',
  };

  it('answers alias and facts requests with the model, and meters each call for the workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws, now } = await start(tx);
      const aliases = await fillSuggestion(tx, priya, ws.id, 'aliases', {
        names: ['Corvana', 'Corvana CRM'],
        category: 'CRM software',
      });
      const facts = await fillSuggestion(tx, priya, ws.id, 'facts', { site: 'corvana.com' }, 'corvana.com');
      const model = new ScriptedModel([
        {
          json: {
            names: [
              { name: 'Corvana', devanagari: ['कोर्वाना'], generic: false },
              { name: 'Corvana CRM', devanagari: ['कोर्वाना सीआरएम'], generic: false },
            ],
          },
        },
        'invalid',
        { json: { facts: [{ field: 'price', value: '₹999 a month', page: 'home', sure: true }] } },
      ]);
      const deps: SuggestDeps = {
        model,
        resolve,
        readPage: (url) =>
          Promise.resolve(
            url === 'https://corvana.com/'
              ? home
              : {
                  ...home,
                  status: 'not_checked',
                  reason: 'not_found',
                  httpStatus: 404,
                  title: null,
                  text: null,
                },
          ),
        now,
        log: quiet,
      };
      const job = setupJob({
        db: tx,
        checkSite: () => Promise.reject(new Error('no site checks here')),
        checkNames: (request) => checkNames(deps, request),
        suggestFacts: (request) => suggestFacts(deps, request),
        now,
        log: quiet,
      });
      expect(await job()).toMatchObject({ claimed: 2, done: 2, failed: 0 });

      const rows = await asUser(
        tx,
        priya,
        (as) => as<{ id: string; state: string; result: unknown }[]>`
          select id, state, result from public.setup_requests where id in (${aliases}, ${facts})`,
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      // Devanagari spellings are suggestions in the answer; nothing is saved as an alias yet.
      expect(readNameChecksResult(byId.get(aliases)?.result)).toMatchObject({
        llm: 'ok',
        model: 'claude-haiku-5-5',
        names: [{ name: 'Corvana', devanagari: ['कोर्वाना'] }, { name: 'Corvana CRM' }],
      });
      expect(readFactsResult(byId.get(facts)?.result)).toMatchObject({
        llm: 'ok',
        facts: [{ field: 'price', value: '₹999 a month', sourceUrl: 'https://corvana.com/', sure: true }],
      });
      const usage = await tx<{ source: string; project_id: string | null }[]>`
        select source, project_id from public.usage_events
        where workspace_id = ${ws.id} and kind = 'llm_call' order by source`;
      expect(usage).toEqual(
        [`llm_call:setup:${aliases}:1:0`, `llm_call:setup:${facts}:1:0`, `llm_call:setup:${facts}:1:1`]
          .sort()
          .map((source) => ({ source, project_id: null })),
      );
    });
  });

  it('fails a request whose params cannot be used at once, without retrying it', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { priya, ws, now } = await start(tx);
      const id = await fillSuggestion(tx, priya, ws.id, 'aliases', { names: [] });
      const model = new ScriptedModel([]);
      const deps: SuggestDeps = {
        model,
        resolve,
        readPage: () => Promise.reject(new Error('unused')),
        now,
        log: quiet,
      };
      const job = setupJob({
        db: tx,
        checkSite: () => Promise.reject(new Error('unused')),
        checkNames: (request) => checkNames(deps, request),
        now,
        log: quiet,
      });
      expect(await job()).toMatchObject({ claimed: 1, done: 0, failed: 1 });
      const [row] = await tx`select state, attempts from public.setup_requests where id = ${id}`;
      expect(row).toEqual({ state: 'failed', attempts: 1 });
      expect(model.requests).toEqual([]);
    });
  });
});
