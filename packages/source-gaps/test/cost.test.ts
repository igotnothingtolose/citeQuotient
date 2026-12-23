import { SOURCES_MONTH, SOURCES_PRICE_MICROS, sourcesMonthMicros } from '@cq/core';
import { costMicros } from '@cq/extraction';
import type { ModelRequest } from '@cq/onboarding';
import { describe, expect, it } from 'vitest';
import { briefRequest, readBrief, type BriefContext } from '../src/briefs';
import { FACTS_PAGE_CHARS, factCheckRequest, readFactConflicts } from '../src/facts-check';
import { sourcePageChecker } from '../src/page-check';
import { pageQuestionRequest, readPageAnswer } from '../src/page-question';
import { BRANDS, sourcePage } from './corvana';

// What a month of a project's sources costs in calls to models (step 12 section 4.10; the running cost
// of F5): the longest question of each kind, at list prices, against what the plan sets aside for it.

/** English runs to about 4 characters a token; names, prices and JSON to fewer. */
const tokens = (text: string): number => Math.ceil(text.length / 3.5);

const cost = (model: string, request: ModelRequest, answer: unknown): number =>
  costMicros(model, model, 'realtime', {
    inputTokens: tokens(request.instructions + JSON.stringify(request.schema) + request.input),
    outputTokens: tokens(JSON.stringify(answer)),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    thinkingTokens: 0,
  });

function pageQuestion(): number {
  const cells = 'reports, reminders and a mobile app for the whole team '.repeat(4);
  const text = Array.from({ length: 40 }, (_, row) => `Row ${row} | PipeLoop | Cor vana | ${cells}`).join(
    '\n',
  );
  const images = Array.from({ length: 20 }, (_, n) => `image: corvanna-logo-${n}.png ${cells}`).join('\n');
  const { question } = sourcePageChecker(BRANDS)(sourcePage(text, { otherText: images }));
  const answer = {
    companies: question!.companies.map((_, n) => ({ id: `c${n + 1}`, named: 'yes', quote: 'x'.repeat(200) })),
  };
  expect(readPageAnswer(answer, question!)).not.toBeNull();
  expect(question!.passages.length).toBeGreaterThan(8);
  return cost('claude-haiku-5-5', pageQuestionRequest(question!), answer);
}

const SHEET = [
  { field: 'price', value: 'Starter ₹799 a month' },
  { field: 'price', value: 'Growth ₹1,499 a month' },
  { field: 'founding_year', value: '2019' },
  { field: 'location', value: 'Pune and Bengaluru' },
  { field: 'service', value: 'WhatsApp inbox, lead follow-ups, mobile app' },
] as const;

function factCheck(): number {
  const quote = 'Corvana started at ₹499 a month and still does.';
  const page = {
    url: 'https://corvana.com/about',
    title: 'About Corvana',
    text: `${quote} ${'We help small teams follow up with every lead. '.repeat(400)}`,
  };
  expect(page.text.length).toBeGreaterThan(FACTS_PAGE_CHARS);
  const conflict = { fact_id: 'f1', says: '₹499 a month', quote };
  const answer = { conflicts: [conflict, conflict, conflict] };
  expect(readFactConflicts(answer, SHEET, page)).toHaveLength(1);
  return cost('claude-haiku-5-5', factCheckRequest(SHEET, page), answer);
}

function brief(): number {
  const context: BriefContext = {
    type: 'get_listed',
    title: 'Get listed on “Top 10 CRM tools for Indian SMEs”',
    finding: null,
    url: 'https://bestcrmguide.in/top-crm-india',
    page: {
      title: 'Top 10 CRM tools for Indian SMEs',
      kind: 'listicle',
      named: ['PipeLoop', 'Briskly', 'Salesmint', 'Ledgerly'],
      snippet: '#1 PipeLoop: best for WhatsApp-first teams, from ₹999 a user',
      payment: null,
      answers: 9,
    },
    client: { name: 'Corvana CRM', short: 'Corvana', domain: 'corvana.com', software: true, market: 'IN' },
    agency: 'Northlight Digital',
    facts: SHEET,
    rivals: ['PipeLoop', 'Briskly', 'Salesmint'],
    questions: Array.from({ length: 20 }, (_, n) => ({
      text: `which crm suits a small sales team in india that sells on whatsapp, question ${n + 1}`,
      lost: n % 2 === 0,
    })),
    notes: '',
    now: new Date('2026-12-05T10:00:00Z'),
  };
  const sentence =
    'Corvana keeps every WhatsApp lead in one place for a small team, and it reminds people to reply. ';
  const answer = {
    what: sentence.repeat(4).trim(),
    why: sentence.repeat(3).trim(),
    outline: Array.from({ length: 6 }, () => sentence.trim()),
    // 120 words, the longest a note is asked to be.
    outreach: sentence.repeat(7).trim(),
  };
  expect(readBrief(answer, context, 'claude-sonnet-5-5')).not.toBeNull();
  return cost('claude-sonnet-5-5', briefRequest(context), answer);
}

describe('what a month of source gaps costs (section 4.10)', () => {
  const own = { ...SOURCES_PRICE_MICROS, pageModel: pageQuestion(), sitePage: factCheck(), brief: brief() };

  it('asks no question that costs more than was planned for it', () => {
    expect(own.pageModel).toBeLessThanOrEqual(SOURCES_PRICE_MICROS.pageModel);
    expect(own.sitePage).toBeLessThanOrEqual(SOURCES_PRICE_MICROS.sitePage);
    expect(own.brief).toBeLessThanOrEqual(SOURCES_PRICE_MICROS.brief);
  });

  it('comes to about $0.26 for a project at its most', () => {
    const { pages, jsShare, modelShare, sitePages, briefs } = SOURCES_MONTH;
    const month =
      pages * ((1 - jsShare) * own.page + jsShare * own.pageWithJs) +
      pages * modelShare * own.pageModel +
      sitePages * own.sitePage +
      briefs * own.brief;
    expect(sourcesMonthMicros(SOURCES_MONTH)).toBe(259_000);
    // Every question at its longest, each asked once; the rest is room for one asked twice.
    expect(month).toBeGreaterThan(150_000);
    expect(month).toBeLessThanOrEqual(259_000);
  });
});
