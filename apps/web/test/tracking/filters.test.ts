import { describe, expect, it } from 'vitest';
import {
  ALL_ANSWERS,
  NO_FILTERS,
  addWeeks,
  answersHref,
  carriedQuery,
  competitorsHref,
  filterQuery,
  mondayOf,
  parseAnswersQuery,
  parseAskedName,
  parseCompetitorFilters,
  parseFilters,
  queueHref,
  weekOf,
} from '../../lib/tracking/filters';

const PROMPT = '0d0d0d0d-0000-4000-8000-00000000000A';
const BRAND = '0c0c0c0c-0000-4000-8000-000000000002';

describe('the tracking filters in the address (F2-12, F2-15)', () => {
  it('reads engine, intent, language, prompt, dates and the trend’s metric', () => {
    expect(
      parseFilters({
        week: '2026-11-30',
        engine: 'gemini',
        intent: 'comparison',
        language: 'hi',
        prompt: PROMPT,
        weeks: '26',
        metric: 'citation_rate',
      }),
    ).toEqual({
      week: '2026-11-30',
      engine: 'gemini',
      intent: 'comparison',
      language: 'hi',
      prompt: PROMPT.toLowerCase(),
      weeks: 26,
      metric: 'citation_rate',
    });
  });

  it('drops anything malformed, so an edited address shows the default view', () => {
    expect(
      parseFilters({
        week: '2026-12-01',
        engine: 'perplexity',
        intent: 'navigational',
        language: 'fr',
        prompt: 'not-a-uuid',
        weeks: '7',
        metric: 'raw_answers',
      }),
    ).toEqual(NO_FILTERS);
    expect(parseFilters(new URLSearchParams('week=2026-02-30&weeks=12'))).toEqual(NO_FILTERS);
    expect(parseFilters({ engine: ['chatgpt', 'gemini'] }).engine).toBe('chatgpt');
  });

  it('writes the query with the defaults left out', () => {
    expect(filterQuery(NO_FILTERS)).toBe('');
    expect(filterQuery(NO_FILTERS, { engine: 'ai_mode', weeks: 52 })).toBe('?engine=ai_mode&weeks=52');
    const filters = parseFilters({ week: '2026-11-30', intent: 'price', metric: 'average_position' });
    expect(parseFilters(new URLSearchParams(filterQuery(filters).slice(1)))).toEqual(filters);
  });

  it('carries the filters and dates to another client, but not a prompt of this one', () => {
    expect(
      carriedQuery({ week: '2026-11-30', engine: 'chatgpt', language: 'en', prompt: PROMPT, weeks: '8' }),
    ).toBe('?week=2026-11-30&engine=chatgpt&language=en&weeks=8');
  });

  it('counts weeks Monday to Sunday in UTC', () => {
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-11-29')).toBeNull();
    expect(addWeeks('2026-11-30', -1)).toBe('2026-11-23');
    expect(addWeeks('2026-12-28', 1)).toBe('2027-01-04');
    expect(weekOf(new Date('2026-12-06T23:59:59Z'))).toBe('2026-11-30');
    expect(weekOf(new Date('2026-12-07T00:00:00Z'))).toBe('2026-12-07');
  });
});

describe('the address of the answers behind a number (F2-17)', () => {
  it('keeps a phrase only with its brand, and a sane page', () => {
    expect(parseAnswersQuery({ phrase: 'affordable' }).phrase).toBeNull();
    expect(parseAnswersQuery({ brand: BRAND, phrase: 'affordable', page: '3' })).toMatchObject({
      brand: BRAND,
      phrase: 'affordable',
      page: 3,
    });
    expect(parseAnswersQuery({ page: '-1' }).page).toBe(1);
    expect(parseAnswersQuery({ page: '1.5' }).page).toBe(1);
    expect(parseAnswersQuery({ brand: BRAND, phrase: 'x'.repeat(201) }).phrase).toBeNull();
    expect(parseAnswersQuery({ branded: '1' }).branded).toBe(true);
  });

  it('links with only what the number was computed over', () => {
    expect(answersHref('/w/a/projects/b', {})).toBe('/w/a/projects/b/answers');
    expect(
      answersHref('/w/a/projects/b', {
        week: '2026-11-30',
        engine: 'gemini',
        brand: BRAND,
        phrase: 'generous free plan',
      }),
    ).toBe(`/w/a/projects/b/answers?week=2026-11-30&engine=gemini&brand=${BRAND}&phrase=generous+free+plan`);
    expect(answersHref('/w/a/projects/b', { phrase: 'orphan', branded: true, page: 2 })).toBe(
      '/w/a/projects/b/answers?branded=1&page=2',
    );
  });

  it('lists the answers that cite a site or a page, with nothing but the list’s own filters (F5-01)', () => {
    const asked = { week: '2026-11-30', intent: 'price', prompt: PROMPT, branded: '1', check: PROMPT };
    expect(parseAnswersQuery({ ...asked, site: 'saasreviewhub.com', engine: 'gemini', run: '2' })).toEqual({
      ...ALL_ANSWERS,
      site: 'saasreviewhub.com',
      engine: 'gemini',
      run: 2,
    });
    // A page is the narrower of the two.
    const page = parseAnswersQuery({ site: 'saasreviewhub.com', source: PROMPT });
    expect([page.source, page.site]).toEqual([PROMPT.toLowerCase(), null]);
    expect(answersHref('/w/a/projects/b', page)).toBe(
      `/w/a/projects/b/answers?source=${PROMPT.toLowerCase()}`,
    );
    const profile = answersHref('/w/a/projects/b', { site: 'profile:R&D “CRM” पुणे' });
    expect(parseAnswersQuery(new URL(profile, 'https://app.example').searchParams).site).toBe(
      'profile:R&D “CRM” पुणे',
    );
    for (const site of ['', 'x'.repeat(301), 'a\u0000b'])
      expect(parseAnswersQuery({ ...asked, site })).toMatchObject({ site: null, week: '2026-11-30' });
    expect(parseAnswersQuery({ source: 'c1' })).toEqual(ALL_ANSWERS);
  });

  it('lists one run of 3 or one flag (step 09 section 4.5)', () => {
    expect(parseAnswersQuery({ run: '2', flag: 'no_sources' })).toMatchObject({ run: 2, flag: 'no_sources' });
    for (const run of ['0', '4', '1.5', 'x']) expect(parseAnswersQuery({ run }).run).toBeNull();
    expect(parseAnswersQuery({ flag: 'raw' }).flag).toBeNull();
    expect(answersHref('/w/a/projects/b', { week: '2026-11-30', run: 3, flag: 'cited_not_named' })).toBe(
      '/w/a/projects/b/answers?week=2026-11-30&run=3&flag=cited_not_named',
    );
  });
});

describe('the Competitors page’s address (step 11, F4-06)', () => {
  const BASE = '/w/w1/projects/p1';

  it('takes a name an answer uses to the new-brand queue of that answer’s week (S09-05)', () => {
    expect(queueHref(BASE, 'Ledgerly', '2026-11-30')).toBe(
      `${BASE}/competitors?week=2026-11-30&name=Ledgerly#new-brands`,
    );
    // An audit's answer belongs to no week; the queue then shows the latest.
    const href = queueHref(BASE, 'R&D कोर्वाना #1', null);
    expect(href).toBe(
      `${BASE}/competitors?name=R%26D+%E0%A4%95%E0%A5%8B%E0%A4%B0%E0%A5%8D%E0%A4%B5%E0%A4%BE%E0%A4%A8%E0%A4%BE+%231#new-brands`,
    );
    expect(parseAskedName(new URL(href, 'https://app.example').searchParams)).toBe('R&D कोर्वाना #1');
  });

  it('reads only a name a brand could have', () => {
    expect(parseAskedName({ name: '  Pipe   Loop ' })).toBe('Pipe Loop');
    for (const name of [undefined, '', '   ', 'x'.repeat(121), 'a\u0007b'])
      expect(parseAskedName({ name })).toBeNull();
  });

  it('reads a week, an engine, an intent and a label of either kind', () => {
    expect(
      parseCompetitorFilters({ week: '2026-11-30', engine: 'ai_mode', intent: 'price', label: 'open' }),
    ).toEqual({ week: '2026-11-30', engine: 'ai_mode', intent: 'price', label: 'open', versus: null });
    expect(parseCompetitorFilters({ label: 'they_rank_higher' })).toMatchObject({
      label: null,
      versus: 'they_rank_higher',
    });
    expect(parseCompetitorFilters({ week: '2026-12-01', engine: 'perplexity', label: 'winning' })).toEqual({
      week: null,
      engine: null,
      intent: null,
      label: null,
      versus: null,
    });
  });

  it('keeps the week, engine and intent from the page to a rival’s, each with its own labels', () => {
    const filters = parseCompetitorFilters({ engine: 'gemini', intent: 'price', label: 'missing' });
    expect(competitorsHref(BASE)).toBe(`${BASE}/competitors`);
    expect(competitorsHref(BASE, filters)).toBe(
      `${BASE}/competitors?engine=gemini&intent=price&label=missing`,
    );
    expect(competitorsHref(BASE, filters, 'b1')).toBe(`${BASE}/competitors/b1?engine=gemini&intent=price`);
    expect(competitorsHref(BASE, { ...filters, versus: 'sometimes' }, 'b1')).toBe(
      `${BASE}/competitors/b1?engine=gemini&intent=price&label=sometimes`,
    );
    expect(competitorsHref(BASE, { week: '2026-11-23' })).toBe(`${BASE}/competitors?week=2026-11-23`);
  });
});
