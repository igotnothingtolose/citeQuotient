import {
  ENGINES,
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  RUNS_PER_CHECK,
  SITE_LABEL_NAMES,
  auditAnswers,
  brandInCell,
  citedSites,
  coverage,
  formatCount,
  formatMetric,
  formatPercent,
  formatRange,
  isThirdParty,
  isValid,
  labelsByEngine,
  mentionRate,
  metricAnswerOf,
  namedIn,
  otherBrandsShare,
  phraseCounts,
  sentimentShare,
  shareOfVoice,
  sourceMix,
  type CitedSite,
  type Engine,
  type Language,
  type Market,
  type MetricAnswer,
  type MetricValue,
  type SiteLabel,
} from '@cq/core';
import { answerHighlights, type Highlight } from '@cq/evidence/highlights';
import { INTENT_LABELS, PROMPT_INTENTS, type PromptIntent } from '@cq/onboarding/prompts';
import {
  AI_CRAWLERS,
  CRAWLER_STATUS_LABELS,
  countsTowardReach,
  crawlerNote,
  type CrawlerAccess,
  type CrawlerStatus,
  type LlmsTxtState,
} from './crawlers';
import type { AuditRival, AuditRun, Findings, LostRow } from './findings';
import { EFFORT_LABELS } from './fix-defaults';
import type { Fix, FixQuestion } from './fixes';
import type { CheckedPages } from './pages';
import { KEY_PAGE_LABELS, type WrongFact } from './site-facts';
import { ENGINE_NAMES, MARKET_IN_WORDS, listWords, numberWord, plural, possessive } from './words';

/**
 * The audit report (step 10 section 4.4; F1-14, F1-15, SP-27): twelve blocks and a method line,
 * frozen when the audit is published. The snapshot holds the figures as the metric layer gave them
 * and the sentences around them, so the web page and the PDF print the same thing for as long as the
 * link lives, whatever changes in the app. Every number keeps its range, its run count or the answers
 * it rests on (DR-02), and what was not checked says so (SP-35).
 */

/** A number as shown, with what it rests on. */
export interface Figure {
  readonly text: string;
  /** For a bar's length; null when there is no number to draw. */
  readonly value: number | null;
  /** The lowest and highest of the runs: "30.1% to 33.3%". */
  readonly range: string | null;
}

export interface Tile {
  readonly label: string;
  readonly value: string;
  /** Set small after the value: " of 19". */
  readonly of: string | null;
  readonly note: string;
  readonly warn: boolean;
}

export interface SovRow {
  readonly name: string;
  readonly prospect: boolean;
  /** The "Other brands" row. */
  readonly others: boolean;
  /** A rival taken from the answers (F1-17). */
  readonly found: boolean;
  readonly all: Figure;
  readonly engines: readonly Figure[];
}

/** One answer, word for word, as the engine gave it. */
export interface ExactAnswer {
  readonly question: string;
  readonly engine: Engine;
  readonly run: number;
  readonly of: number;
  readonly capturedAt: string | null;
  readonly model: string | null;
  readonly markdown: string;
  /** The brands and phrases marked in it, at offsets into `markdown`. */
  readonly highlights: readonly Highlight[];
  /** The sites it cites, in order. */
  readonly sources: readonly string[];
  readonly note: string;
}

export interface LostQuestionRow {
  readonly question: string;
  readonly winner: string;
  readonly engines: readonly Engine[];
  readonly answer: ExactAnswer | null;
}

export interface CrawlerRow {
  readonly token: string;
  readonly purpose: string;
  readonly status: CrawlerStatus;
  readonly statusText: string;
  /** One of the five read for information. */
  readonly information: boolean;
}

export interface PerceptionRow {
  readonly name: string;
  readonly prospect: boolean;
  readonly positive: string | null;
  readonly neutral: string | null;
  readonly negative: string | null;
  readonly mentions: number;
  readonly phrases: readonly { readonly text: string; readonly count: number }[];
}

export interface BrandedQuestion {
  readonly question: string;
  readonly named: number;
  readonly answers: number;
  readonly engines: string;
  /** Null when no mention carries a sentiment. */
  readonly positive: number | null;
  readonly wrong: string | null;
  readonly wrongNote: string | null;
}

export interface ReportFix {
  readonly title: string;
  readonly detail: string;
  readonly targets: string;
  readonly effort: string;
  /** The questions it should move (F1-11). */
  readonly questions: readonly string[];
  /** It should move every question, so the report does not list them one by one. */
  readonly everyQuestion: boolean;
}

export interface AuditReport {
  readonly version: 1;
  readonly brand: string;
  readonly short: string;
  readonly domain: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  readonly capturedOn: string;
  readonly headline: string;
  readonly tiles: readonly Tile[];
  readonly shareOfVoice: {
    readonly note: string;
    readonly rows: readonly SovRow[];
    readonly returned: { readonly all: string; readonly engines: readonly string[] };
    readonly engineNote: string;
  };
  readonly lost: {
    readonly intro: string;
    readonly rows: readonly LostQuestionRow[];
  };
  readonly sources: {
    readonly total: number;
    readonly note: string;
    readonly types: readonly {
      readonly name: string;
      readonly share: number;
      readonly count: number;
      readonly own: boolean;
    }[];
  };
  readonly sites: readonly {
    readonly site: string;
    readonly type: string;
    readonly answers: number;
    readonly named: boolean;
    readonly label: SiteLabel | null;
    readonly labelText: string;
  }[];
  readonly rivalPages: {
    readonly note: string;
    readonly rows: readonly {
      readonly title: string;
      readonly url: string;
      readonly host: string;
      readonly snippet: string;
      readonly cited: string;
      readonly named: readonly string[];
    }[];
    readonly more: number;
  };
  readonly wrongFacts: {
    /** What the block says when it lists nothing. */
    readonly none: string | null;
    readonly rows: readonly {
      readonly questions: readonly string[];
      readonly label: string;
      readonly says: string;
      readonly saysNote: string;
      readonly engine: string;
      readonly website: string;
      readonly websiteNote: string;
      readonly still: string | null;
      readonly stillNote: string;
      readonly quote: string;
    }[];
  };
  readonly crawlers: { readonly rows: readonly CrawlerRow[]; readonly note: string };
  readonly perception: { readonly rows: readonly PerceptionRow[]; readonly note: string };
  readonly near: {
    readonly rows: readonly {
      readonly question: string;
      readonly engine: string;
      readonly named: string;
      readonly winner: string;
    }[];
    readonly note: string;
  };
  readonly branded: { readonly rows: readonly BrandedQuestion[]; readonly none: string | null };
  readonly fixes: {
    readonly title: string;
    readonly rows: readonly ReportFix[];
    /** Page 1's "start here" box: the first fix, with why it comes first. */
    readonly first: { readonly title: string; readonly detail: string } | null;
  };
  readonly method: { readonly line: string; readonly notes: readonly string[] };
}

export interface ReportInput {
  readonly brand: string;
  /** The brand as sentences use it: "Corvana" for "Corvana CRM". */
  readonly short: string;
  readonly domain: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  readonly prospectKey: string;
  readonly rivals: readonly AuditRival[];
  readonly questions: readonly FixQuestion[];
  readonly runs: readonly AuditRun[];
  readonly findings: Findings;
  readonly crawlers: readonly CrawlerAccess[];
  readonly llmsTxt: LlmsTxtState;
  readonly pages: CheckedPages;
  readonly wrongFacts: readonly WrongFact[];
  /** Facts were read from the website, so claims could be compared with it. */
  readonly factsChecked: boolean;
  readonly factsCheckedOn: string | null;
  readonly fixes: readonly Fix[];
  /** The audit's start, when no answer carries a time. */
  readonly startedAt: string;
}

/** Rows the blocks list, so the print stays six A4 pages. */
export const SITES_SHOWN = 5;
export const RIVAL_PAGES_SHOWN = 4;
export const PHRASES_SHOWN = 2;
export const NEAR_SHOWN = 8;
export const WRONG_FACTS_SHOWN = 3;

const ORDER: Readonly<Record<string, number>> = Object.fromEntries(ENGINES.map((engine, i) => [engine, i]));

/** The market's own clock, for the times a report prints: the person reading it is there. */
export const MARKET_TIME_ZONES: Readonly<Record<Market, string>> = {
  IN: 'Asia/Kolkata',
  US: 'America/New_York',
  UK: 'Europe/London',
};

/** "7 September 2026", in the market's time zone. */
export function reportDate(iso: string, market: Market): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: MARKET_TIME_ZONES[market],
  }).format(new Date(iso));
}

/** "7 Sep", for a date already given in full nearby. */
function shortDate(iso: string, market: Market): string {
  const [day, month] = reportDate(iso, market).split(' ');
  return `${day} ${month?.slice(0, 3)}`;
}

const figure = (metric: string, value: MetricValue): Figure => ({
  text: formatMetric(metric, value),
  value: value.value,
  range: formatRange(metric, value.range),
});

/** "the one question that names Corvana", "the 2 questions that name Corvana". */
const brandedWords = (count: number, short: string): string =>
  count === 1 ? `the one question that names ${short}` : `the ${count} questions that name ${short}`;

export function buildReport(input: ReportInput): AuditReport {
  const { short, market, findings } = input;
  const captured =
    input.runs
      .map((run) => run.captured_at)
      .filter((at): at is string => at !== null)
      .sort()[0] ?? input.startedAt;
  const capturedOn = reportDate(captured, market);
  return {
    version: 1,
    brand: input.brand,
    short,
    domain: input.domain,
    category: input.category,
    market,
    language: input.language,
    capturedOn,
    headline: headlineOf(findings, short),
    tiles: tilesOf(input),
    shareOfVoice: shareBlock(input),
    lost: lostBlock(input),
    sources: sourcesBlock(findings, short),
    sites: sitesBlock(findings.answers, input.prospectKey),
    rivalPages: rivalPagesBlock(input.pages, short),
    wrongFacts: wrongFactsBlock(input),
    crawlers: crawlersBlock(input),
    perception: perceptionBlock(input),
    near: nearBlock(findings, input.prospectKey, short),
    branded: brandedBlock(input),
    fixes: fixesBlock(input.fixes, input.questions),
    method: methodBlock(input, capturedOn),
  };
}

/**
 * The one finding that matters, with its number (decision S10-02): how many of the questions the
 * leading rival is recommended in (named in at least 2 of 3 runs on some engine), and how many the
 * prospect appears in at all.
 */
export function headlineOf({ prospect, leader }: Findings, short: string): string {
  const of = plural(prospect.questions, 'buyer question');
  if (prospect.questions === 0) return `Not enough answers came back to say who AI recommends.`;
  const appears =
    prospect.named === 0 ? `${short} appears in none.` : `${short} appears in ${prospect.named}.`;
  const rival = leader?.counts.recommended ?? 0;
  if (rival === 0 && prospect.recommended === 0)
    return `AI recommends no brand consistently across ${of}. ${appears}`;
  if (prospect.recommended > rival)
    return leader && rival > 0
      ? `AI recommends ${short} in ${prospect.recommended} of ${of}. ${leader.name} follows in ${rival}.`
      : `AI recommends ${short} in ${prospect.recommended} of ${of}, and no rival consistently.`;
  if (leader && prospect.recommended === rival)
    return `AI recommends ${short} and ${leader.name} equally often: each in ${rival} of ${of}.`;
  return `AI recommends ${leader?.name ?? 'a rival'} in ${rival} of ${of}. ${appears}`;
}

/** Larger shares first; of two that are level, the rival the headline names. */
const byShare =
  ({ leader }: Findings) =>
  (a: { key: string; share: number | null }, b: { key: string; share: number | null }): number =>
    (b.share ?? -1) - (a.share ?? -1) || Number(b.key === leader?.key) - Number(a.key === leader?.key);

function tilesOf(input: ReportInput): Tile[] {
  const { findings, prospectKey, short, rivals, crawlers, pages } = input;
  const { answers, lost, prospect } = findings;
  const sov = shareOfVoice(answers, prospectKey);
  const rate = mentionRate(answers, prospectKey);
  const top = rivals
    .flatMap(({ key, name }) => {
      const share = shareOfVoice(answers, key).value;
      return share === null ? [] : [{ key, name, share }];
    })
    .sort(byShare(findings))[0];
  const tiles: Tile[] = [
    {
      label: 'Share of voice',
      value: formatMetric('share_of_voice', sov),
      of: null,
      note: top
        ? sov.value !== null && sov.value > top.share
          ? `${short} leads; ${top.name} has ${formatPercent(top.share)}`
          : `${top.name} leads with ${formatPercent(top.share)}`
        : `of the brands named in ${plural(rate.n_valid, 'answer')}`,
      warn: false,
    },
    {
      label: 'Mention rate',
      value: formatMetric('mention_rate', rate),
      of: null,
      note:
        rate.value === null
          ? `${plural(rate.n_valid, 'answer')} came back`
          : `${formatCount(rate.numerator ?? 0)} of ${plural(rate.denominator ?? 0, 'answer')} name ${short}`,
      warn: false,
    },
    {
      label: 'Questions lost',
      value: formatCount(lost.length),
      of: ` of ${prospect.questions}`,
      note: lost.length > 0 ? `A rival wins; ${short} is absent` : `No rival takes one from ${short}`,
      warn: false,
    },
  ];
  const status = new Map(crawlers.map((entry) => [entry.token, entry.status] as const));
  if (status.get('OAI-SearchBot') === 'blocked')
    tiles.push({
      label: 'ChatGPT search',
      value: 'Blocked',
      of: null,
      note: 'robots.txt shuts out OAI-SearchBot',
      warn: true,
    });
  else if (status.get('Googlebot') === 'blocked')
    tiles.push({
      label: 'Google’s AI answers',
      value: 'Blocked',
      of: null,
      note: 'robots.txt shuts out Googlebot',
      warn: true,
    });
  else {
    const read = pages.asked - pages.counts.not_checked;
    tiles.push({
      label: 'Pages naming rivals only',
      value: formatCount(pages.rivalPages.length),
      of: null,
      note: read > 0 ? `of ${plural(read, 'cited page')} checked` : 'No cited page could be checked',
      warn: false,
    });
  }
  return tiles;
}

function shareBlock(input: ReportInput): AuditReport['shareOfVoice'] {
  const { findings, prospectKey, short, rivals, questions } = input;
  const { answers } = findings;
  const on = (engine: Engine): MetricAnswer[] => answers.filter((answer) => answer.engine === engine);
  const row = (key: string, name: string, extra: Pick<SovRow, 'prospect' | 'found'>): SovRow => ({
    name,
    others: false,
    ...extra,
    all: figure('share_of_voice', shareOfVoice(answers, key)),
    engines: ENGINES.map((engine) => figure('share_of_voice', shareOfVoice(on(engine), key))),
  });
  const listed = [prospectKey, ...rivals.map((rival) => rival.key)];
  const brands = [
    { key: prospectKey, row: row(prospectKey, short, { prospect: true, found: false }) },
    ...rivals.map(({ key, name, found }) => ({ key, row: row(key, name, { prospect: false, found }) })),
  ]
    .map((brand) => ({ ...brand, share: brand.row.all.value }))
    .sort(byShare(findings))
    .map((brand) => brand.row);
  const others = otherBrandsShare(answers, listed);
  const rows =
    (others.numerator ?? 0) > 0
      ? [
          ...brands,
          {
            name: 'Other brands',
            prospect: false,
            others: true,
            found: false,
            all: figure('share_of_voice', others),
            engines: ENGINES.map((engine) => figure('share_of_voice', otherBrandsShare(on(engine), listed))),
          },
        ]
      : brands;
  const counted = shareOfVoice(answers, prospectKey);
  const valid = answers.filter(isValid).length;
  const branded = questions.filter((question) => question.branded).length;
  const found = rivals.some((rival) => rival.found);
  const answering = ENGINES.filter((engine) => on(engine).some(isValid)).map(
    (engine) => ENGINE_NAMES[engine],
  );
  const note = [
    `Each brand’s share of the ${plural(counted.denominator ?? 0, 'brand mention')} in ${plural(valid, 'answer')}${
      answering.length > 0 ? ` from ${listWords(answering)}` : ''
    }${branded > 0 ? `, leaving out ${brandedWords(branded, short)}` : ''}.`,
    ...(found
      ? ['No rivals were given, so the brands named most in the answers stand in: “found in answers”.']
      : []),
  ].join(' ');
  const returned = (list: readonly MetricAnswer[]): string =>
    `${formatCount(list.filter(isValid).length)} of ${formatCount(list.length)}`;
  return {
    note,
    rows,
    returned: { all: returned(answers), engines: ENGINES.map((engine) => returned(on(engine))) },
    engineNote: engineNoteOf(input),
  };
}

/** Where the prospect is named, engine by engine, in a sentence or two. */
function engineNoteOf({ findings, prospectKey, short, questions }: ReportInput): string {
  const asked = questions.filter((question) => !question.branded).length;
  const on = `On the ${plural(asked, 'question')} that ${asked === 1 ? 'doesn’t' : 'don’t'} name ${short}`;
  const rates = ENGINES.map((engine) => ({
    engine,
    rate: mentionRate(
      findings.answers.filter((answer) => answer.engine === engine),
      prospectKey,
      { bootstrap: false },
    ),
  })).filter(
    (each): each is { engine: Engine; rate: MetricValue & { value: number } } => each.rate.value !== null,
  );
  if (rates.length === 0) return `${on}, too few answers came back to compare the engines.`;
  const never = rates.filter(({ rate }) => rate.value === 0).map(({ engine }) => engine);
  const most = [...rates].sort((a, b) => b.rate.value - a.rate.value)[0]!;
  if (never.length === rates.length) return `${on}, no engine names it.`;
  const byName = never.filter((engine) =>
    findings.branded.some(
      (answer) => answer.engine === engine && isValid(answer) && namedIn(answer, prospectKey),
    ),
  );
  const neverWords = listWords(never.map((engine) => ENGINE_NAMES[engine]));
  return [
    never.length === 0
      ? `${on}, every engine names it at least once.`
      : `${on}, ${neverWords} never ${never.length === 1 ? 'names' : 'name'} it${
          byName.length === never.length
            ? `; ${never.length === 1 ? 'it does' : 'they do'} only when asked about ${short} by name`
            : ''
        }.`,
    `${ENGINE_NAMES[most.engine]} names it most often.`,
  ].join(' ');
}

function lostBlock(input: ReportInput): AuditReport['lost'] {
  const { findings, short, questions } = input;
  const { lost } = findings;
  const asked = questions.filter((question) => !question.branded).length;
  const takers = new Map<string, { name: string; count: number }>();
  for (const row of lost)
    takers.set(row.key, { name: row.name, count: (takers.get(row.key)?.count ?? 0) + 1 });
  const wins = [...takers.values()].map(({ name, count }, index) =>
    index === 0 ? `${name} wins ${count}` : `${name} ${count}`,
  );
  return {
    intro:
      lost.length === 0
        ? `No rival takes one of the ${plural(asked, 'question')} from ${short}: none wins on two engines while ${short} is missing there.`
        : `In ${lost.length} of the ${plural(asked, 'question')} that don’t name ${short}, a rival wins on at least two engines and ${short} is not named there in any of ${RUNS_PER_CHECK} runs. ${listWords(wins)}.`,
    rows: lost.map((row) => ({
      question: sentence(row.question.text),
      winner: row.name,
      engines: row.engines,
      answer: exactAnswer(input, row),
    })),
  };
}

const sentence = (text: string): string => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

/**
 * The answer shown for a lost question: from ChatGPT where it is one of the engines lost, otherwise
 * the first that is, and the middle one of the runs that name the winner.
 */
function exactAnswer({ runs, short, prospectKey }: ReportInput, row: LostRow): ExactAnswer | null {
  const engine = row.engines.includes('chatgpt') ? 'chatgpt' : row.engines[0];
  if (!engine) return null;
  const cell = runs.filter((run) => run.prompt_id === row.question.id && run.engine === engine);
  const valid = cell.filter((run) => isValid(metricAnswerOf(run)));
  const naming = valid
    .filter((run) => run.markdown !== null && namedIn(metricAnswerOf(run), row.key))
    .sort((a, b) => a.run - b.run);
  const chosen = naming[Math.floor(naming.length / 2)];
  if (!chosen || chosen.markdown === null) return null;
  const hosts = (chosen.extraction?.citations ?? []).flatMap((citation) =>
    citation.kind === 'business_profile'
      ? []
      : [(citation.host ?? citation.site ?? '').replace(/^www\./, '')],
  );
  const named = valid.filter((run) => namedIn(metricAnswerOf(run), prospectKey)).length;
  return {
    question: sentence(row.question.text),
    engine,
    run: chosen.run,
    of: cell.length,
    capturedAt: chosen.captured_at,
    model: chosen.model_label?.trim() || null,
    markdown: chosen.markdown,
    highlights: answerHighlights(chosen.markdown, chosen.extraction?.brands ?? []),
    sources: [...new Set(hosts.filter((host) => host !== ''))],
    note:
      named === 0
        ? `${short}: not named in any of ${valid.length} runs`
        : `${short}: named in ${named} of ${valid.length} runs`,
  };
}

/** The citation rows as the report reads them out; a kind that no answer cites is left out. */
function sourcesBlock({ answers }: Findings, short: string): AuditReport['sources'] {
  const mix = sourceMix(answers);
  const rows = [
    { name: 'Review sites and listicles', count: mix.bySubtype.review_site, own: false },
    { name: 'Rival websites', count: mix.byType.rival, own: false },
    { name: 'Community sites', count: mix.byType.community, own: false },
    {
      name: 'Directories and profiles',
      count: mix.bySubtype.directory + mix.byType.business_profile,
      own: false,
    },
    { name: 'News sites', count: mix.bySubtype.news, own: false },
    { name: 'Marketplaces', count: mix.bySubtype.marketplace, own: false },
    { name: 'Other sites', count: mix.bySubtype.other, own: false },
    { name: `${possessive(short)} own site`, count: mix.byType.own, own: true },
  ];
  return {
    total: mix.total,
    note:
      mix.total === 0
        ? 'No answer to those questions showed its sources.'
        : `Share of the ${plural(mix.total, 'citation')} in answers to those questions, by type of site. A site counts once per answer.`,
    types: rows
      // The prospect's own share is worth saying when it is nothing.
      .filter((row) => row.count > 0 || (row.own && mix.total > 0))
      .map((row) => ({ ...row, share: mix.total === 0 ? 0 : row.count / mix.total })),
  };
}

const SITE_TYPES: Readonly<Record<string, string>> = {
  review_site: 'Review site',
  news: 'News',
  directory: 'Directory',
  marketplace: 'Marketplace',
};

const siteType = (site: CitedSite): string =>
  site.kind === 'business_profile'
    ? 'Business profile'
    : site.class === 'community'
      ? 'Community'
      : (SITE_TYPES[site.subtype ?? ''] ?? 'Website');

function sitesBlock(answers: readonly MetricAnswer[], prospectKey: string): AuditReport['sites'] {
  return citedSites(answers, prospectKey)
    .filter((site) => isThirdParty(site.class) && site.kind === 'website')
    .slice(0, SITES_SHOWN)
    .map((site) => ({
      site: site.site,
      type: siteType(site),
      answers: site.answers,
      named: site.naming > 0,
      label: site.label,
      labelText: site.label ? SITE_LABEL_NAMES[site.label] : 'Too few to label',
    }));
}

function rivalPagesBlock(pages: CheckedPages, short: string): AuditReport['rivalPages'] {
  const { rivalPages, asked, counts } = pages;
  const read = asked - counts.not_checked;
  const unread = counts.not_checked;
  const checked =
    asked === 0
      ? 'No third-party page was cited, so there was nothing to check.'
      : `We read ${formatCount(read)} of the ${plural(asked, 'most-cited third-party page')}${
          unread > 0
            ? `; ${formatCount(unread)} could not be read and ${unread === 1 ? 'is' : 'are'} left out`
            : ''
        }.`;
  return {
    note:
      rivalPages.length === 0
        ? `${checked}${read > 0 ? ` None lists a rival and leaves ${short} out.` : ''}`
        : `AI cites these pages often. Each one names your rivals and leaves ${short} out. ${checked}`,
    rows: rivalPages.slice(0, RIVAL_PAGES_SHOWN).map((page) => ({
      title: page.title,
      url: page.url,
      host: page.host === 'reddit.com' ? 'reddit.com thread' : page.host,
      snippet: page.snippet,
      cited: `${plural(page.answers, 'answer')} to ${plural(page.prompts.length, 'question')}`,
      named: page.named,
    })),
    more: Math.max(0, rivalPages.length - RIVAL_PAGES_SHOWN),
  };
}

const FACT_TITLES: Readonly<Record<WrongFact['field'], string>> = {
  price: 'Wrong price',
  plan: 'Wrong plan',
  location: 'Wrong location',
  service: 'Wrong service',
  founding_year: 'Wrong founding year',
  other: 'Wrong fact',
};

/** "ChatGPT, 3 of 3 runs", or "ChatGPT 3 of 3 runs and Gemini 2 of 3 runs". */
function seenWords(fact: Pick<WrongFact, 'seen'>): string {
  const seen = [...fact.seen].sort((a, b) => (ORDER[a.engine] ?? 0) - (ORDER[b.engine] ?? 0));
  const separator = seen.length === 1 ? ', ' : ' ';
  return listWords(
    seen.map(({ engine, runs, of }) => `${ENGINE_LABELS[engine]}${separator}${runs} of ${of} runs`),
  );
}

function wrongFactsBlock({
  wrongFacts,
  factsChecked,
  factsCheckedOn,
  questions,
  short,
  market,
}: ReportInput): AuditReport['wrongFacts'] {
  const texts = new Map(questions.map((question) => [question.id, sentence(question.text)] as const));
  if (!factsChecked)
    return {
      none: `Not checked: no facts could be read from ${possessive(short)} website to compare the answers with.`,
      rows: [],
    };
  return {
    none:
      wrongFacts.length === 0
        ? `No claim contradicted ${possessive(short)} website in 2 or more of ${RUNS_PER_CHECK} runs.`
        : null,
    rows: wrongFacts.slice(0, WRONG_FACTS_SHOWN).map((fact) => ({
      questions: [...new Set(fact.seen.map((seen) => texts.get(seen.prompt_id) ?? ''))].filter(Boolean),
      label: FACT_TITLES[fact.field],
      says: fact.says,
      saysNote:
        fact.seen.length === 1 && fact.seen[0]
          ? `In ${fact.seen[0].runs} of ${fact.seen[0].of} runs`
          : seenWords(fact),
      engine: listWords([...new Set(fact.seen.map((seen) => ENGINE_LABELS[seen.engine]))]),
      website: fact.website,
      websiteNote: `${pathOf(fact.websiteUrl)}${factsCheckedOn ? `, checked ${shortDate(factsCheckedOn, market)}` : ''}`,
      still: fact.stillOn ? KEY_PAGE_LABELS[fact.stillOn.page] : null,
      stillNote: fact.stillOn ? `Still shows ${fact.says}` : 'Not found on the pages read',
      quote: fact.quote,
    })),
  };
}

function pathOf(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return `${hostname.replace(/^www\./, '')}${pathname === '/' ? '' : pathname}`;
  } catch {
    return 'Your website';
  }
}

function crawlersBlock({ crawlers, llmsTxt }: ReportInput): AuditReport['crawlers'] {
  const status = new Map(crawlers.map((entry) => [entry.token, entry] as const));
  return {
    rows: AI_CRAWLERS.map((crawler) => {
      const access = status.get(crawler.token);
      const found: CrawlerStatus = access?.status ?? 'not_checked';
      return {
        token: crawler.token,
        purpose: crawler.purpose,
        status: found,
        statusText:
          found === 'partly' && access
            ? `${CRAWLER_STATUS_LABELS.partly}: ${access.blockedPaths.join(', ')}`
            : CRAWLER_STATUS_LABELS[found],
        information: !countsTowardReach(crawler),
      };
    }),
    note: crawlerNote(crawlers, llmsTxt),
  };
}

function perceptionBlock({ findings, prospectKey, short, rivals }: ReportInput): AuditReport['perception'] {
  const { answers, mentions } = findings;
  const count = (key: string): number => mentions.find((brand) => brand.key === key)?.answers ?? 0;
  const rows = [
    ...rivals.map((rival) => ({ key: rival.key, name: rival.name, prospect: false })),
    { key: prospectKey, name: short, prospect: true },
  ].sort((a, b) => Number(a.prospect) - Number(b.prospect) || count(b.key) - count(a.key));
  const share = (key: string, sentiment: 'positive' | 'neutral' | 'negative'): string | null => {
    const value = sentimentShare(answers, key, sentiment, { bootstrap: false }).value;
    return value === null ? null : formatPercent(value, 0);
  };
  const named = count(prospectKey);
  return {
    rows: rows.map((row) => ({
      name: row.name,
      prospect: row.prospect,
      positive: share(row.key, 'positive'),
      neutral: share(row.key, 'neutral'),
      negative: share(row.key, 'negative'),
      mentions: count(row.key),
      phrases: phraseCounts(answers, row.key, PHRASES_SHOWN),
    })),
    note: [
      'Positive, neutral and negative are shares of each brand’s own mentions.',
      named === 0
        ? `${short} has none.`
        : named < 20
          ? `${short} has ${named}, too few to rate; a brand needs 20.`
          : 'A brand with fewer than 20 mentions is not rated.',
      'The number after a phrase counts the answers that use it.',
    ].join(' '),
  };
}

function nearBlock({ near, won }: Findings, prospectKey: string, short: string): AuditReport['near'] {
  const runs = (cell: { readonly runs: number }, k: number): string =>
    `${k} of ${Math.max(cell.runs, k)} runs`;
  const k = (cell: Parameters<typeof brandInCell>[0]): number => brandInCell(cell, prospectKey)?.k ?? 0;
  const outright = won[0];
  return {
    rows: near.slice(0, NEAR_SHOWN).map(({ question, cell, winner }) => ({
      question: sentence(question.text),
      engine: ENGINE_LABELS[cell.engine],
      named: runs(cell, k(cell)),
      winner,
    })),
    note: [
      near.length === 0
        ? `No engine names ${short} on a question that a rival wins.`
        : near.length > NEAR_SHOWN
          ? `${near.length - NEAR_SHOWN} more like these.`
          : won.length === 0
            ? `These are the cheapest wins: the engines already name ${short} at least once.`
            : '',
      won.length === 1 && outright
        ? `${short} wins one pair outright: “${sentence(outright.question.text)}” on ${ENGINE_LABELS[outright.cell.engine]}, named in ${runs(outright.cell, k(outright.cell))}.`
        : won.length > 1
          ? `${short} wins ${won.length} question and engine pairs outright.`
          : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}

function brandedBlock({
  findings,
  questions,
  prospectKey,
  short,
  wrongFacts,
}: ReportInput): AuditReport['branded'] {
  const rows = questions
    .filter((question) => question.branded)
    .map((question): BrandedQuestion => {
      const valid = findings.branded.filter((answer) => answer.prompt_id === question.id && isValid(answer));
      const naming = valid.flatMap((answer) => {
        const brand = namedIn(answer, prospectKey);
        return brand ? [{ engine: answer.engine, sentiment: brand.sentiment }] : [];
      });
      const engines = new Set(naming.map((answer) => answer.engine)).size;
      const wrong = wrongFacts.find((fact) => fact.seen.some((seen) => seen.prompt_id === question.id));
      return {
        question: sentence(question.text),
        named: naming.length,
        answers: valid.length,
        engines:
          engines === ENGINES.length ? `on all ${ENGINES.length} engines` : `on ${plural(engines, 'engine')}`,
        positive: naming.some((answer) => answer.sentiment !== null)
          ? naming.filter((answer) => answer.sentiment === 'positive').length
          : null,
        wrong: wrong?.says ?? null,
        wrongNote: wrong
          ? seenWords({ seen: wrong.seen.filter((seen) => seen.prompt_id === question.id) })
          : null,
      };
    });
  return { rows, none: rows.length === 0 ? `No question in this audit names ${short}.` : null };
}

function fixesBlock(fixes: readonly Fix[], questions: readonly FixQuestion[]): AuditReport['fixes'] {
  const texts = new Map(questions.map((question) => [question.id, sentence(question.text)] as const));
  const first = fixes[0];
  return {
    title:
      fixes.length === 0
        ? 'No fix stands out'
        : `${numberWord(fixes.length)} ${fixes.length === 1 ? 'fix' : 'fixes, in order'}`,
    rows: fixes.map((fix) => ({
      title: fix.title,
      detail: fix.detail,
      targets: fix.targets,
      effort: EFFORT_LABELS[fix.effort] ?? 'Medium',
      questions: fix.questions.flatMap((id) => texts.get(id) ?? []),
      everyQuestion: fix.questions.length === questions.length,
    })),
    first: first ? { title: first.title, detail: firstFixWords(first) } : null,
  };
}

/** Why the first fix comes first, for page 1. */
function firstFixWords(fix: Fix): string {
  const targets = fix.targets.replace(/^./, (letter) => letter.toLowerCase());
  if (fix.kind === 'unblock_crawler' && fix.detail.includes('OAI-SearchBot'))
    return `Your robots.txt blocks OAI-SearchBot, the crawler behind ChatGPT search. OpenAI says sites that opt out of it are not shown in ChatGPT search answers. Changing it touches ${targets}.`;
  return `${fix.detail} It should help ${targets}.`;
}

/** F1-15: what was asked, when, and how much came back. */
export function methodLine(input: {
  readonly questions: number;
  readonly branded: number;
  readonly returned: number;
  readonly requested: number;
  readonly capturedOn: string;
  readonly market: Market;
  readonly language: Language;
  readonly short: string;
}): string {
  const { questions, branded, short } = input;
  const asked = `${plural(questions, 'question')} × ${ENGINES.length} engines × ${RUNS_PER_CHECK} runs = ${formatCount(auditAnswers(questions))} answers`;
  const headline = questions - branded;
  return `${asked}, captured ${input.capturedOn}, ${MARKET_LABELS[input.market]}, desktop, ${LANGUAGE_LABELS[input.language]}. ${formatCount(input.returned)} of ${formatCount(input.requested)} answers returned; headline numbers use ${
    branded === 0
      ? `all ${headline} questions`
      : `the ${plural(headline, 'question')} that ${headline === 1 ? 'doesn’t' : 'don’t'} name ${short}`
  }.`;
}

function methodBlock(input: ReportInput, capturedOn: string): AuditReport['method'] {
  const { findings, questions, short, market, language } = input;
  const all = coverage(findings.all);
  const branded = questions.filter((question) => question.branded).length;
  const per = ENGINES.map((engine) => {
    const value = coverage(findings.all.filter((answer) => answer.engine === engine));
    return `${ENGINE_LABELS[engine]} ${formatCount(value.numerator ?? 0)} of ${formatCount(value.denominator ?? 0)}`;
  });
  const noOverview = findings.all.filter((answer) => answer.status === 'no_ai_overview').length;
  const noAnswer = findings.all.filter((answer) => answer.status === 'no_answer').length;
  // The model failed, or ran out of time: the alias matcher alone read these answers.
  const namesOnly = findings.all.filter(
    (answer) =>
      isValid(answer) && (answer.extraction === 'llm_failed' || answer.extraction === 'llm_unavailable'),
  ).length;
  const mix = PROMPT_INTENTS.map((intent) => ({
    intent,
    count: questions.filter((question) => question.intent === intent).length,
  })).filter(({ count }) => count > 0);
  const models = labelsByEngine(findings.all);
  const named = ENGINES.flatMap((engine) => {
    const labels = models.get(engine);
    return labels ? [`${ENGINE_LABELS[engine]} ${listWords(labels)}`] : [];
  });
  const unnamed = ENGINES.filter((engine) => !models.has(engine)).map((engine) => ENGINE_LABELS[engine]);
  const intents = (intent: PromptIntent): string => INTENT_LABELS[intent].toLowerCase();
  return {
    line: methodLine({
      questions: questions.length,
      branded,
      returned: all.numerator ?? 0,
      requested: all.denominator ?? 0,
      capturedOn,
      market,
      language,
      short,
    }),
    notes: [
      [
        `Answers returned per engine: ${per.join(', ')}.`,
        noOverview > 0
          ? `Google showed no AI Overview for ${formatCount(noOverview)}; ${noOverview === 1 ? 'it counts' : 'they count'} as returned and stay out of the AI Overviews figures.`
          : '',
        noAnswer > 0
          ? `${plural(noAnswer, 'answer')} came back empty and ${noAnswer === 1 ? 'stays' : 'stay'} out of every figure.`
          : '',
        namesOnly > 0
          ? `${plural(namesOnly, 'answer')} ${namesOnly === 1 ? 'was' : 'were'} read for known brand names only, so other brands, sentiment and phrases in ${namesOnly === 1 ? 'it' : 'them'} are not counted.`
          : '',
        named.length > 0
          ? `Models: ${named.join(', ')}${unnamed.length > 0 ? `; ${listWords(unnamed)} ${unnamed.length === 1 ? 'does' : 'do'} not name theirs` : ''}.`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
      `${numberWord(mix.length)} buyer ${mix.length === 1 ? 'intent' : 'intents'}: ${listWords(
        mix.map(({ intent, count }) => `${intents(intent)} (${count})`),
      )}.${
        branded > 0
          ? ` Headline numbers leave out ${branded === 1 ? 'the branded question, which its own block covers' : 'the branded questions, which their own block covers'}.`
          : ''
      } A rival wins an engine when it is named in at least 2 of ${RUNS_PER_CHECK} runs with the best average position. Ranges show the lowest and highest of the ${RUNS_PER_CHECK} runs.`,
      `${
        input.pages.asked === 0
          ? 'The answers cite no third-party page to check.'
          : `The ${input.pages.asked === 1 ? 'most-cited third-party page is' : `${formatCount(input.pages.asked)} most-cited third-party pages are`} read and checked.`
      } Facts are compared with your website as it read that day. Every question was asked at country level, as from ${MARKET_IN_WORDS[market]}.`,
      'AI answers vary from run to run, so an audit is a snapshot. Weekly tracking shows the trend.',
    ],
  };
}
