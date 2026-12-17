import { pageCheck, parseSiteInput, refusedCheck, type SiteCheck } from '@cq/onboarding';
import { SITE_FIXTURES, type SiteFixtureHost } from '@cq/onboarding/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import {
  fileFactsRead,
  fileNameCheck,
  fileSiteCheck,
  nameFromSite,
  readSetupAnswers,
  readSetupDraft,
  saveProjectSetup,
  toSetupAnswer,
} from '../../lib/workspaces/setup';
import { fakeDb, type FakeDb } from './fake-db';

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const R1 = '0b9c1d2e-0000-4000-8000-0000000000a1';
const R2 = '0b9c1d2e-0000-4000-8000-0000000000a2';
const R3 = '0b9c1d2e-0000-4000-8000-0000000000a3';
const NOW = new Date('2026-12-16T10:00:00Z');

/** A domain or rival check of a recorded home page, as the worker stores it. */
function checked(host: SiteFixtureHost, kind: 'domain' | 'rival' = 'domain'): SiteCheck {
  const input = parseSiteInput(host);
  if (!input.ok) throw new Error(host);
  return pageCheck({ kind, input: host, now: NOW }, input, host, SITE_FIXTURES[host].read);
}

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
});

describe('asking the worker (F8-02 to F8-05)', () => {
  it('files a domain or rival check as typed, and hands back its id', async () => {
    db.on('setup_requests', 'insert', { data: [{ id: R1 }], error: null });
    const filed = await fileSiteCheck(db.client, W, { kind: 'rival', site: '  rivalco.com/crm ' });
    expect(filed).toEqual({ ok: true, id: R1 });
    const [insert] = db.queriesOn('setup_requests', 'insert');
    expect(insert?.payload).toEqual({ workspace_id: W, kind: 'rival', input: 'rivalco.com/crm' });
  });

  it('refuses an empty site or another kind before asking', async () => {
    expect(await fileSiteCheck(db.client, W, { kind: 'rival', site: '   ' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupSite,
    });
    expect((await fileSiteCheck(db.client, W, { kind: 'facts', site: 'corvana.com' })).ok).toBe(false);
    expect(
      (await fileSiteCheck(db.client, 'not-a-workspace', { kind: 'domain', site: 'corvana.com' })).ok,
    ).toBe(false);
    expect(db.queries).toHaveLength(0);
  });

  it('says the hourly limit in words when the database refuses it', async () => {
    db.on('setup_requests', 'insert', {
      data: null,
      error: { code: 'P0001', hint: 'setup_rate', message: 'too many setup requests' },
    });
    expect(await fileSiteCheck(db.client, W, { kind: 'domain', site: 'corvana.com' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupRate,
    });
  });

  it('files the name check with the names cleaned, and the facts read with the site as a host', async () => {
    db.on(
      'setup_requests',
      'insert',
      { data: [{ id: R1 }], error: null },
      { data: [{ id: R2 }], error: null },
    );
    expect(
      await fileNameCheck(db.client, W, {
        brand: 'Corvana CRM',
        names: ['Corvana CRM', ' Corvana ', 'Corvana'],
        category: 'CRM software',
      }),
    ).toEqual({ ok: true, id: R1 });
    expect(await fileFactsRead(db.client, W, { site: 'https://www.Corvana.com/about' })).toEqual({
      ok: true,
      id: R2,
    });
    const [names, facts] = db.queriesOn('setup_requests', 'insert');
    expect(names?.payload).toEqual({
      workspace_id: W,
      kind: 'aliases',
      input: 'Corvana CRM',
      params: { names: ['Corvana CRM', 'Corvana'], category: 'CRM software' },
    });
    expect(facts?.payload).toEqual({
      workspace_id: W,
      kind: 'facts',
      input: 'corvana.com',
      params: { site: 'corvana.com' },
    });
  });

  it('refuses a name check without names and a facts read of a social profile', async () => {
    expect((await fileNameCheck(db.client, W, { brand: 'Corvana', names: [], category: null })).ok).toBe(
      false,
    );
    expect((await fileFactsRead(db.client, W, { site: 'https://www.instagram.com/corvanacrm/' })).ok).toBe(
      false,
    );
    expect(db.queries).toHaveLength(0);
  });
});

describe('reading the answers', () => {
  it('shows a check in words: verdict, lines, the final domain and a likely name', () => {
    const answer = toSetupAnswer({
      id: R1,
      kind: 'domain',
      state: 'done',
      result: { ...checked('corvana.com') },
    });
    expect(answer.state).toBe('done');
    if (answer.state !== 'done' || (answer.kind !== 'domain' && answer.kind !== 'rival'))
      throw new Error('kind');
    expect(answer.site.verdict).toBe('ok');
    expect(answer.site.host).toBe('corvana.com');
    expect(answer.site.site).toBe('corvana.com');
    expect(answer.site.name).toBe('Corvana CRM');
    expect(answer.site.lines.every((line) => line.tone === 'ok')).toBe(true);
  });

  it('keeps a blocked check blocked, with its reason', () => {
    const answer = toSetupAnswer({
      id: R1,
      kind: 'domain',
      state: 'done',
      result: { ...checked('halvora.com') },
    });
    if (answer.state !== 'done' || (answer.kind !== 'domain' && answer.kind !== 'rival'))
      throw new Error('kind');
    expect(answer.site.verdict).toBe('blocked');
    expect(answer.site.lines.some((line) => line.tone === 'bad')).toBe(true);

    const instagram = parseSiteInput('https://www.instagram.com/corvanacrm/');
    if (instagram.ok) throw new Error('instagram');
    const social = toSetupAnswer({
      id: R2,
      kind: 'rival',
      state: 'done',
      result: {
        ...refusedCheck(
          { kind: 'rival', input: 'https://www.instagram.com/corvanacrm/', now: NOW },
          instagram,
        ),
      },
    });
    if (social.state !== 'done' || social.kind !== 'rival') throw new Error('kind');
    expect(social.site.verdict).toBe('blocked');
    expect(social.site.summary).not.toBe('Checked');
  });

  it('says waiting or failed rather than guessing (SP-35)', () => {
    expect(toSetupAnswer({ id: R1, kind: 'domain', state: 'pending', result: null })).toEqual({
      id: R1,
      state: 'waiting',
    });
    expect(toSetupAnswer({ id: R1, kind: 'facts', state: 'running', result: null }).state).toBe('waiting');
    expect(toSetupAnswer({ id: R1, kind: 'facts', state: 'failed', result: null }).state).toBe('failed');
    // An answer that cannot be read is shown as not checked.
    expect(toSetupAnswer({ id: R1, kind: 'aliases', state: 'done', result: { version: 2 } }).state).toBe(
      'failed',
    );
  });

  it('reads the name check and the facts read as the worker wrote them', () => {
    const names = toSetupAnswer({
      id: R1,
      kind: 'aliases',
      state: 'done',
      result: {
        version: 1,
        kind: 'aliases',
        names: [{ name: 'Corvana', devanagari: ['कोर्वाना'], generic: false }],
        llm: 'ok',
        model: 'claude-haiku-5-5',
        checkedAt: NOW.toISOString(),
      },
    });
    expect(names).toMatchObject({
      state: 'done',
      kind: 'aliases',
      names: { llm: 'ok', model: 'claude-haiku-5-5' },
    });
    const facts = toSetupAnswer({
      id: R2,
      kind: 'facts',
      state: 'done',
      result: {
        version: 1,
        kind: 'facts',
        site: 'corvana.com',
        pages: [{ page: 'home', url: 'https://www.corvana.com/', status: 'ok', reason: null }],
        facts: [
          { field: 'price', value: '₹1,499 a month', sourceUrl: 'https://www.corvana.com/', sure: true },
        ],
        llm: 'ok',
        model: 'claude-haiku-5-5',
        checkedAt: NOW.toISOString(),
      },
    });
    expect(facts).toMatchObject({ state: 'done', kind: 'facts', facts: { facts: [{ field: 'price' }] } });
  });

  it('asks only about this workspace’s requests, with the person’s session', async () => {
    db.on('setup_requests', 'select', {
      data: [{ id: R1, kind: 'domain', state: 'pending', result: null }],
      error: null,
    });
    expect(await readSetupAnswers(db.client, W, [R1.toUpperCase()])).toEqual({
      ok: true,
      answers: [{ id: R1, state: 'waiting' }],
    });
    const [query] = db.queriesOn('setup_requests', 'select');
    expect(query?.filters).toContainEqual(['eq', 'workspace_id', W]);
    expect(query?.filters).toContainEqual(['in', 'id', [R1]]);
    expect((await readSetupAnswers(db.client, W, ['nope'])).ok).toBe(false);
    expect((await readSetupAnswers(db.client, W, [])).ok).toBe(false);
  });

  it('names a brand from its title when the title names the domain, else from the domain', () => {
    expect(nameFromSite('Corvana CRM | Sales software for growing teams', 'corvana.com')).toBe('Corvana CRM');
    expect(nameFromSite('Zoho CRM - Top-rated Sales CRM Software', 'zoho.com')).toBe('Zoho CRM');
    expect(nameFromSite('Salesforce: The #1 AI CRM', 'salesforce.com')).toBe('Salesforce');
    expect(nameFromSite('Welcome to our website, the home of great software', 'brindle.in')).toBe('Brindle');
    expect(nameFromSite(null, 'shieldcart.in')).toBe('Shieldcart');
    expect(nameFromSite('HubSpot', null)).toBeNull();
  });
});

describe('the setup as confirmed', () => {
  const draft = {
    brandName: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    domains: [R1],
    aliases: [
      { alias: 'Corvana', matchCase: false, contextWords: [] },
      { alias: 'कोर्वाना', matchCase: false, contextWords: [] },
    ],
    rivals: [
      {
        name: 'Rivalco',
        requestId: R2,
        aliases: [{ alias: 'Rival Co', matchCase: false, contextWords: [] }],
      },
    ],
    facts: [
      {
        field: 'price',
        value: '₹1,499 a month',
        source: 'website',
        sourceUrl: 'https://www.corvana.com/pricing',
      },
      { field: 'location', value: 'Pune', source: 'user', sourceUrl: 'https://ignored.example/' },
    ],
    prompts: [
      { text: 'best CRM software in India', intent: 'discovery', language: 'en', schedule: 'weekly' },
      { text: 'Is corvana good for small teams?', intent: 'brand', language: 'en', schedule: 'weekly' },
      { text: 'BEST crm software in india', intent: 'discovery', language: 'en', schedule: 'weekly' },
    ],
  };

  it('becomes create_project_setup’s input, with the branded mark worked out here (F2-03)', () => {
    expect(readSetupDraft(draft)).toEqual({
      brand_name: 'Corvana CRM',
      market: 'IN',
      language: 'en',
      domains: [{ request_id: R1 }],
      aliases: [
        { alias: 'Corvana', match_case: false, context_words: [] },
        { alias: 'कोर्वाना', match_case: false, context_words: [] },
      ],
      rivals: [
        {
          name: 'Rivalco',
          request_id: R2,
          aliases: [{ alias: 'Rival Co', match_case: false, context_words: [] }],
        },
      ],
      facts: [
        {
          field: 'price',
          value: '₹1,499 a month',
          source: 'website',
          source_url: 'https://www.corvana.com/pricing',
        },
        // The person's own fact keeps no page.
        { field: 'location', value: 'Pune', source: 'user', source_url: null },
      ],
      prompts: [
        {
          text: 'best CRM software in India',
          intent: 'discovery',
          language: 'en',
          schedule: 'weekly',
          is_branded: false,
        },
        // "corvana" matches the alias Corvana, which is not case-sensitive.
        {
          text: 'Is corvana good for small teams?',
          intent: 'brand',
          language: 'en',
          schedule: 'weekly',
          is_branded: true,
        },
      ],
    });
  });

  it('honours an alias’s capitalisation and keeps the browser’s branded mark out', () => {
    const setup = readSetupDraft({
      ...draft,
      brandName: 'Plum Goodness',
      aliases: [{ alias: 'Plum', matchCase: true, contextWords: ['skincare'] }],
      prompts: [
        {
          text: 'best plum face oil',
          intent: 'discovery',
          language: 'en',
          schedule: 'daily',
          is_branded: true,
        },
        { text: 'Is Plum good for oily skin?', intent: 'brand', language: 'en', schedule: 'weekly' },
      ],
    });
    expect(setup?.aliases).toEqual([{ alias: 'Plum', match_case: true, context_words: ['skincare'] }]);
    expect(setup?.prompts.map((prompt) => [prompt.schedule, prompt.is_branded])).toEqual([
      ['daily', false],
      ['weekly', true],
    ]);
  });

  it('refuses a setup with anything missing, unchecked or doubled', () => {
    const refusals: unknown[] = [
      null,
      { ...draft, brandName: ' ' },
      { ...draft, market: 'FR' },
      { ...draft, language: 'fr' },
      { ...draft, domains: [] },
      { ...draft, domains: ['corvana.com'] },
      { ...draft, domains: [R1, R1] },
      {
        ...draft,
        domains: [
          R1,
          R2,
          R3,
          '0b9c1d2e-0000-4000-8000-0000000000a4',
          '0b9c1d2e-0000-4000-8000-0000000000a5',
          '0b9c1d2e-0000-4000-8000-0000000000a6',
        ],
      },
      { ...draft, rivals: [{ name: 'Corvana CRM', requestId: R2, aliases: [] }] },
      {
        ...draft,
        rivals: [
          { name: 'Rivalco', requestId: R2, aliases: [] },
          { name: 'rivalco', requestId: R3, aliases: [] },
        ],
      },
      { ...draft, rivals: [{ name: 'Rivalco', requestId: 'rivalco.com', aliases: [] }] },
      { ...draft, aliases: [{ alias: 'x'.repeat(121), matchCase: false, contextWords: [] }] },
      { ...draft, aliases: [{ alias: 'Corvana', matchCase: 'yes', contextWords: [] }] },
      { ...draft, facts: [{ field: 'revenue', value: '1', source: 'user', sourceUrl: null }] },
      { ...draft, facts: [{ field: 'price', value: '₹1', source: 'website', sourceUrl: null }] },
      {
        ...draft,
        facts: [{ field: 'price', value: '₹1', source: 'website', sourceUrl: 'javascript:alert(1)' }],
      },
      { ...draft, prompts: [{ text: '', intent: 'discovery', language: 'en', schedule: 'weekly' }] },
      { ...draft, prompts: [{ text: 'best crm', intent: 'gossip', language: 'en', schedule: 'weekly' }] },
      { ...draft, prompts: [{ text: 'best crm', intent: 'discovery', language: 'en', schedule: 'hourly' }] },
    ];
    for (const value of refusals) expect(readSetupDraft(value), JSON.stringify(value)).toBeNull();
  });
});

describe('Start tracking', () => {
  it('saves the setup in one call and hands back the project', async () => {
    db.onRpc('create_project_setup', { data: R3, error: null });
    const saved = await saveProjectSetup(db.client, W, {
      brandName: 'Corvana CRM',
      market: 'US',
      language: 'en',
      domains: [R1],
      aliases: [],
      rivals: [],
      facts: [],
      prompts: [{ text: 'best CRM software', intent: 'discovery', language: 'en', schedule: 'weekly' }],
    });
    expect(saved).toEqual({ ok: true, projectId: R3 });
    expect(db.rpcCalls).toHaveLength(1);
    expect(db.rpcCalls[0]).toMatchObject({
      name: 'create_project_setup',
      args: {
        p_workspace_id: W,
        p_setup: { brand_name: 'Corvana CRM', market: 'US', domains: [{ request_id: R1 }] },
      },
    });
  });

  it('refuses a malformed setup without asking the database', async () => {
    expect(await saveProjectSetup(db.client, W, { brandName: 'Corvana' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupInvalid,
    });
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('turns a refusal into words, naming the plan limit for the upgrade prompt (F8-08)', async () => {
    const setup = {
      brandName: 'Corvana CRM',
      market: 'IN',
      language: 'en',
      domains: [R1],
      prompts: [{ text: 'best CRM software', intent: 'discovery', language: 'en', schedule: 'weekly' }],
    };
    db.onRpc('create_project_setup', {
      data: null,
      error: { code: 'P0001', hint: 'limit_prompts', message: 'prompt limit reached' },
    });
    expect(await saveProjectSetup(db.client, W, setup)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.limitPrompts,
      limit: 'prompts',
    });
    db.onRpc('create_project_setup', {
      data: null,
      error: { code: '22023', hint: 'setup_unchecked', message: 'no accepted check' },
    });
    expect(await saveProjectSetup(db.client, W, setup)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.setupUnchecked,
    });
    db.onRpc('create_project_setup', {
      data: null,
      error: { code: 'P0001', hint: 'brand_workspace_has_project', message: 'one project' },
    });
    expect(await saveProjectSetup(db.client, W, setup)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.brandHasProject,
    });
  });
});
