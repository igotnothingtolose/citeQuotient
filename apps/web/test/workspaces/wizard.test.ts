import type { FactsResult, NameChecksResult } from '@cq/onboarding';
import { describe, expect, it } from 'vitest';
import type { SetupAnswer, SiteCheckView } from '../../lib/workspaces/setup';
import {
  GIVE_UP_MS,
  SLOW_MS,
  aliasRows,
  askWorker,
  checksFor,
  displayUrl,
  factRows,
  factsOf,
  lacksContext,
  languagesOf,
  namesOf,
  promptRows,
  questionsFit,
  readContextWords,
  setupDraft,
  siteOf,
  statusOf,
  tallyPrompts,
  waitingIds,
  wantsDevanagari,
  type AliasRow,
  type Answers,
  type Filed,
  type PlanRoom,
} from '../../lib/workspaces/wizard';

const T = 1_797_400_000_000;
const R1 = '0b9c1d2e-0000-4000-8000-0000000000a1';
const R2 = '0b9c1d2e-0000-4000-8000-0000000000a2';
const R3 = '0b9c1d2e-0000-4000-8000-0000000000a3';

const filed = (id: string | null, error: string | null = null, filedAt = T): Filed => ({
  id,
  error,
  filedAt,
});

const SITE: SiteCheckView = {
  host: 'corvana.com',
  site: 'corvana.com',
  finalHost: 'corvana.com',
  path: null,
  title: 'Corvana CRM | Sales software for growing teams',
  name: 'Corvana CRM',
  verdict: 'ok',
  summary: 'Checked',
  lines: [{ tone: 'ok', text: 'DNS: corvana.com resolves' }],
};

const NAMES: NameChecksResult = {
  version: 1,
  kind: 'aliases',
  names: [
    { name: 'Corvana CRM', devanagari: ['कोर्वाना सीआरएम'], generic: false },
    { name: 'Corvana', devanagari: ['कोर्वाना'], generic: false },
    { name: 'Plum', devanagari: ['प्लम'], generic: true },
  ],
  llm: 'ok',
  model: 'claude-haiku-5-5',
  checkedAt: '2026-12-16T10:00:00Z',
};

const FACTS: FactsResult = {
  version: 1,
  kind: 'facts',
  site: 'corvana.com',
  pages: [
    { page: 'home', url: 'https://www.corvana.com/', status: 'ok', reason: null },
    { page: 'pricing', url: 'https://www.corvana.com/pricing', status: 'ok', reason: null },
    { page: 'about', url: 'https://www.corvana.com/about', status: 'not_checked', reason: 'not_found' },
  ],
  facts: [
    { field: 'price', value: '₹1,499 a month', sourceUrl: 'https://www.corvana.com/pricing', sure: true },
    { field: 'other', value: '10,000+ customers', sourceUrl: 'https://www.corvana.com/', sure: false },
  ],
  llm: 'ok',
  model: 'claude-haiku-5-5',
  checkedAt: '2026-12-16T10:00:00Z',
};

describe('requests to the worker', () => {
  const answers: Answers = {
    [R1]: { id: R1, state: 'done', kind: 'domain', site: SITE },
    [R2]: { id: R2, state: 'failed' },
    [R3]: { id: R3, state: 'waiting' },
  };

  it('says where each request stands, giving up rather than waiting for ever (SP-35)', () => {
    expect(statusOf(filed(null), answers, T)).toBe('filing');
    expect(statusOf(filed(null, 'Too many checks'), answers, T)).toBe('refused');
    expect(statusOf(filed(R1), answers, T)).toBe('done');
    expect(statusOf(filed(R2), answers, T)).toBe('failed');
    expect(statusOf(filed(R3), answers, T + 1_000)).toBe('waiting');
    expect(statusOf(filed(R3), answers, T + SLOW_MS + 1)).toBe('slow');
    expect(statusOf(filed(R3), answers, T + GIVE_UP_MS + 1)).toBe('failed');
  });

  it('asks again only about requests still open, each once', () => {
    expect(waitingIds([filed(R1), filed(R3), filed(R3), null, undefined, filed(null)], answers, T)).toEqual([
      R3,
    ]);
    expect(waitingIds([filed(R3)], answers, T + GIVE_UP_MS + 1)).toEqual([]);
  });

  it('reads each kind of answer only as that kind', () => {
    const all: Record<string, SetupAnswer> = {
      ...answers,
      n: { id: 'n', state: 'done', kind: 'aliases', names: NAMES },
      f: { id: 'f', state: 'done', kind: 'facts', facts: FACTS },
    };
    expect(siteOf(filed(R1), all)).toBe(SITE);
    expect(siteOf(filed('n'), all)).toBeNull();
    expect(namesOf(filed('n'), all)).toBe(NAMES);
    expect(factsOf(filed('f'), all)).toBe(FACTS);
    expect(factsOf(null, all)).toBeNull();
  });
});

describe('one request and its answer', () => {
  it('shows each state on the way, and hands over every kind of answer', async () => {
    const seen: string[] = [];
    let asks = 0;
    const asked = await askWorker(
      () => Promise.resolve({ id: 'n' }),
      {
        read: (ids) => {
          expect(ids).toEqual(['n']);
          asks += 1;
          return Promise.resolve({
            answers:
              asks < 2
                ? [{ id: 'n', state: 'waiting' }]
                : [{ id: 'n', state: 'done', kind: 'aliases', names: NAMES }],
          });
        },
        wait: () => Promise.resolve(),
        live: () => true,
      },
      ({ status }) => seen.push(status),
    );
    expect(asks).toBe(2);
    expect([...new Set(seen)]).toEqual(['filing', 'waiting', 'done']);
    expect(asked && namesOf(asked.filed, asked.answers)).toBe(NAMES);
  });

  it('drops the answer nobody waits for: a newer question, or another page', async () => {
    const shown: string[] = [];
    const answer = askWorker(
      () => Promise.resolve({ id: 'n' }),
      { read: () => Promise.reject(new Error('unused')), wait: () => Promise.resolve(), live: () => false },
      ({ status }) => shown.push(status),
    );
    expect(await answer).toBeNull();
    expect(shown).toEqual([]);
  });
});

describe('aliases (F8-04)', () => {
  const corvana = { name: 'Corvana CRM', site: 'corvana.com', title: SITE.title, category: 'CRM software' };

  it('suggests names from the brand, the title and the domain, all ticked, the brand’s own name first', () => {
    const rows = aliasRows(corvana, null, { devanagari: true }, { 'corvana crm': { on: false } }, []);
    const aliases = rows.map((row) => row.alias);
    expect(aliases).toContain('Corvana');
    expect(aliases).toContain('corvana.com');
    // The brand's own name always counts (the matcher adds it), so it cannot be unticked.
    expect(rows[0]).toMatchObject({
      alias: 'Corvana CRM',
      own: true,
      on: true,
      source: 'The brand name: always counts',
    });
    expect(rows.every((row) => row.on && !row.manual)).toBe(true);
  });

  it('adds the Devanagari spellings the name check found, where answers may be in Hindi', () => {
    const checks = checksFor(corvana, NAMES);
    expect(checks?.map((check) => check.name)).toEqual(['Corvana CRM', 'Corvana']);
    const india = aliasRows(corvana, checks, { devanagari: true }, {}, []);
    expect(india.filter((row) => row.devanagari).map((row) => row.alias)).toEqual([
      'कोर्वाना सीआरएम',
      'कोर्वाना',
    ]);
    expect(india.find((row) => row.devanagari)?.source).toBe('Devanagari transliteration, suggested');
    const us = aliasRows(corvana, checks, { devanagari: false }, {}, []);
    expect(us.some((row) => row.devanagari)).toBe(false);
    expect(wantsDevanagari('IN', ['en'])).toBe(true);
    expect(wantsDevanagari('US', ['en'])).toBe(false);
    expect(wantsDevanagari('UK', ['hi'])).toBe(true);
  });

  it('counts an everyday word only near its context words, which the person can change', () => {
    const plum = { name: 'Plum', site: 'plumgoodness.com', title: null, category: 'skincare' };
    const checks = checksFor(plum, NAMES);
    const rows = aliasRows(plum, checks, { devanagari: false }, {}, []);
    const word = rows.find((row) => row.alias === 'Plum');
    // The brand's own name is the everyday word: it is listed with its rules, which replace the
    // bare name's in the alias matcher.
    expect(word).toMatchObject({
      own: true,
      generic: true,
      matchCase: true,
      contextWords: ['skincare'],
      contextText: 'skincare',
    });
    const edited = aliasRows(
      plum,
      checks,
      { devanagari: false },
      { plum: { contextText: 'Skincare, face oil,  ' } },
      [],
    );
    expect(edited.find((row) => row.alias === 'Plum')?.contextWords).toEqual(['skincare', 'face oil']);
    expect(readContextWords(' , ,')).toEqual([]);
  });

  it('adds what the audit’s answers called the brand, in any script', () => {
    const rows = aliasRows(
      { name: 'Corvana CRM', site: 'corvana.com', answerNames: ['Corvana', 'कोर्वाना', 'Corvana Labs'] },
      null,
      { devanagari: false },
      {},
      [],
    );
    const row = (alias: string) => rows.find((one) => one.alias === alias);
    expect(row('कोर्वाना')).toMatchObject({
      source: 'Named in the audit’s answers',
      devanagari: true,
      on: true,
    });
    expect(row('Corvana Labs')?.source).toBe('Named in the audit’s answers');
    expect(rows.filter((one) => one.key === 'corvana')).toHaveLength(1);
  });

  it('needs a context word for every everyday word that stays ticked', () => {
    const row = (overrides: Partial<AliasRow>): AliasRow => ({
      key: 'plum',
      alias: 'Plum',
      devanagari: false,
      source: 'The brand name: always counts',
      generic: true,
      matchCase: false,
      contextWords: [],
      contextText: '',
      on: true,
      manual: false,
      own: false,
      ...overrides,
    });
    expect(lacksContext([row({})])).toBe(true);
    expect(
      lacksContext([row({ contextWords: ['skincare'] }), row({ on: false }), row({ generic: false })]),
    ).toBe(false);
  });

  it('keeps what the person unticked or added', () => {
    const rows = aliasRows(corvana, null, { devanagari: true }, { corvana: { on: false } }, [
      'Corvana Sales',
      'corvana',
    ]);
    expect(rows.find((row) => row.alias === 'Corvana')?.on).toBe(false);
    const added = rows.filter((row) => row.manual);
    expect(added.map((row) => [row.alias, row.source])).toEqual([['Corvana Sales', 'Added by you']]);
  });
});

describe('the facts sheet (F8-05)', () => {
  it('ticks the facts the model was sure of, each with its page', () => {
    const rows = factRows(FACTS, {}, []);
    expect(rows.map((row) => [row.field, row.on, row.source, row.sourceUrl])).toEqual([
      ['price', true, 'website', 'https://www.corvana.com/pricing'],
      ['other', false, 'website', 'https://www.corvana.com/'],
    ]);
    expect(displayUrl('https://www.corvana.com/pricing/')).toBe('corvana.com/pricing');
    expect(displayUrl('https://www.corvana.com/')).toBe('corvana.com');
  });

  it('makes an edited fact the person’s own, and adds theirs', () => {
    const rows = factRows(FACTS, { 'site:0': { value: '₹1,299 a month' }, 'site:1': { on: true } }, [
      { field: 'location', value: 'Pune' },
    ]);
    expect(rows[0]).toMatchObject({ value: '₹1,299 a month', source: 'user', sourceUrl: null, edited: true });
    expect(rows[1]).toMatchObject({ on: true, source: 'website' });
    expect(rows[2]).toMatchObject({ field: 'location', source: 'user', manual: true, on: true });
    // An edit back to what the site said is the site's again.
    expect(factRows(FACTS, { 'site:0': { value: ' ₹1,499  a month ' } }, [])[0]?.source).toBe('website');
  });
});

describe('prompts (F8-06)', () => {
  const input = {
    brand: 'Corvana CRM',
    category: 'CRM software',
    market: 'IN' as const,
    languages: languagesOf('en+hinglish'),
    rivals: ['Rivalco', 'Zoho CRM'],
    aliases: [{ alias: 'Corvana' }],
  };
  const room: PlanRoom = { name: 'Agency Growth', promptsLeft: 300, dailyLeft: 30, daily: true };

  it('suggests every intent in each language, ticked and weekly', () => {
    const rows = promptRows(input, {}, []);
    expect(new Set(rows.map((row) => row.intent))).toEqual(
      new Set(['discovery', 'comparison', 'problem', 'price', 'brand']),
    );
    expect(new Set(rows.map((row) => row.language))).toEqual(new Set(['en', 'hinglish']));
    expect(rows.every((row) => row.on && row.schedule === 'weekly')).toBe(true);
    expect(rows.filter((row) => row.intent === 'brand').every((row) => row.branded)).toBe(true);
  });

  it('starts from the questions of the brand’s audit instead, in their own language', () => {
    const audit = {
      market: 'IN',
      language: 'en',
      questions: [
        { text: 'best crm for small teams', intent: 'discovery', language: 'en' },
        { text: 'is Corvana CRM worth it', intent: 'brand', language: 'en' },
      ],
    } as const;
    const english = promptRows({ ...input, languages: ['en'] }, {}, [], audit);
    expect(english.map(({ text, branded, on, schedule }) => [text, branded, on, schedule])).toEqual([
      ['best crm for small teams', false, true, 'weekly'],
      ['is Corvana CRM worth it', true, true, 'weekly'],
    ]);
    // A language it did not ask in starts from the templates, after its own questions.
    const both = promptRows({ ...input, languages: ['en', 'hinglish'] }, {}, [], audit);
    expect(both.slice(0, 2).map((row) => row.text)).toEqual(english.map((row) => row.text));
    expect(new Set(both.slice(2).map((row) => row.language))).toEqual(new Set(['hinglish']));
    expect(both.length).toBeGreaterThan(8);
    // Questions about another market, or in no chosen language, are not this project's.
    expect(questionsFit({ market: 'US', languages: ['en'] }, audit)).toBe(false);
    expect(questionsFit({ market: 'IN', languages: ['hi'] }, audit)).toBe(false);
    expect(promptRows({ ...input, market: 'US', languages: ['en'] }, {}, [], audit)).toEqual(
      promptRows({ ...input, market: 'US', languages: ['en'] }, {}, []),
    );
  });

  it('marks a prompt the person adds as branded by the alias rule', () => {
    const rows = promptRows(input, {}, [
      { text: 'does corvana work offline', intent: 'problem', language: 'en' },
      { text: 'crm with whatsapp inbox', intent: 'discovery', language: 'en' },
    ]);
    const added = rows.filter((row) => row.manual);
    expect(added.map((row) => [row.text, row.branded])).toEqual([
      ['does corvana work offline', true],
      ['crm with whatsapp inbox', false],
    ]);
  });

  it('counts what is selected against the plan, daily runs apart (F8-08)', () => {
    const rows = promptRows(input, {}, []);
    const first = rows[0]!;
    const second = rows[1]!;
    const tally = tallyPrompts(
      promptRows(input, { [first.key]: { schedule: 'daily' }, [second.key]: { on: false } }, []),
      room,
    );
    expect(tally.selected).toBe(rows.length - 1);
    expect(tally.daily).toBe(1);
    expect(tally.over).toBe(0);
    expect(tally.mdcPoints).toBeGreaterThan(0);
    const tight = tallyPrompts(rows, { name: 'Agency Starter', promptsLeft: 5, dailyLeft: 0, daily: false });
    expect(tight.over).toBe(rows.length - 5);
    const noDaily = tallyPrompts(promptRows(input, { [first.key]: { schedule: 'daily' } }, []), {
      ...room,
      dailyLeft: 0,
    });
    expect(noDaily.dailyOver).toBe(1);
    expect(tallyPrompts(rows, { ...room, promptsLeft: null }).over).toBe(0);
  });

  it('sees fewer non-branded prompts as a larger change needed to count as real (F2-05)', () => {
    const rows = promptRows(input, {}, []);
    const all = tallyPrompts(rows, room);
    const few = tallyPrompts(
      rows.map((row, index) => (index < 3 ? row : { ...row, on: false })),
      room,
    );
    expect(few.nonBranded).toBeLessThan(all.nonBranded);
    expect(few.mdcPoints!).toBeGreaterThan(all.mdcPoints!);
  });
});

describe('the draft “Start tracking” sends', () => {
  it('holds only what is ticked, the first language as the project’s', () => {
    const plum = { name: 'Plum', site: 'plumgoodness.com', title: null, category: 'skincare' };
    const aliases = aliasRows(plum, checksFor(plum, NAMES), { devanagari: true }, {}, []);
    const corvana = aliasRows(
      { name: 'Corvana CRM', site: 'corvana.com', title: null, category: 'CRM software' },
      null,
      { devanagari: true },
      {},
      [],
    );
    const facts = factRows(FACTS, {}, []);
    const prompts = promptRows(
      {
        brand: 'Plum',
        category: 'skincare',
        market: 'IN',
        languages: ['hinglish', 'en'],
        rivals: [],
        aliases: [],
      },
      {},
      [],
    );
    const base = () => ({
      brandName: ' Plum ',
      market: 'IN' as const,
      languages: ['hinglish', 'en'] as const,
      domains: [R1],
      aliases,
      rivals: [{ name: 'Mamaearth', requestId: R2, aliases: [] }],
      facts,
      prompts: prompts.map((prompt, index) => (index === 0 ? { ...prompt, on: false } : prompt)),
    });
    const draft = setupDraft(base());
    expect(draft.brandName).toBe('Plum');
    expect(draft.language).toBe('hinglish');
    expect(draft.aliases.find((alias) => alias.alias === 'Plum')).toEqual({
      alias: 'Plum',
      matchCase: true,
      contextWords: ['skincare'],
    });
    // A plain brand name needs no alias of its own: the matcher counts it anyway.
    expect(
      setupDraft({ ...base(), aliases: corvana }).aliases.every((alias) => alias.alias !== 'Corvana CRM'),
    ).toBe(true);
    expect(draft.facts).toEqual([
      {
        field: 'price',
        value: '₹1,499 a month',
        source: 'website',
        sourceUrl: 'https://www.corvana.com/pricing',
      },
    ]);
    expect(draft.prompts).toHaveLength(prompts.length - 1);
    expect(draft.rivals).toEqual([{ name: 'Mamaearth', requestId: R2, aliases: [] }]);
  });
});
