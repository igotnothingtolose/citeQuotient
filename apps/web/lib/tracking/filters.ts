import {
  CLIENT_LABELS,
  ENGINES,
  LANGUAGES,
  RIVAL_LABELS,
  RUNS_PER_CHECK,
  TILE_METRICS,
  type ClientLabel,
  type Engine,
  type Language,
  type RivalLabel,
  type TileMetric,
} from '@cq/core';
import type { AnswerFlag, PromptIntent } from '../supabase/database';
import { isUuid } from '../workspaces/ids';

/*
 * The tracking screens' filters, carried in the address (F2-12, F2-15): engine, intent, language,
 * prompt and dates (the week shown and how many weeks the trend covers), and the trend's metric.
 * Anything malformed is dropped, so an edited address shows the default view rather than an error.
 * No server imports: the client switcher reads these too.
 */

export const INTENTS: readonly PromptIntent[] = ['discovery', 'comparison', 'problem', 'price', 'brand'];

export const INTENT_LABELS: Readonly<Record<PromptIntent, string>> = {
  discovery: 'Discovery',
  comparison: 'Comparison',
  problem: 'Problem',
  price: 'Price',
  brand: 'Brand',
};

/** How many weeks the trend can cover; 12 by default. */
export const TREND_WEEKS = [8, 12, 26, 52] as const;
export const DEFAULT_TREND_WEEKS = 12;

export interface TrackingFilters {
  /** The Monday of the week shown; null for the latest week with numbers. */
  readonly week: string | null;
  readonly engine: Engine | null;
  readonly intent: PromptIntent | null;
  readonly language: Language | null;
  /** One prompt version; its own rows replace the roll-ups. */
  readonly prompt: string | null;
  readonly weeks: number;
  readonly metric: TileMetric;
}

export const NO_FILTERS: TrackingFilters = {
  week: null,
  engine: null,
  intent: null,
  language: null,
  prompt: null,
  weeks: DEFAULT_TREND_WEEKS,
  metric: 'mention_rate',
};

export type Params = Readonly<Record<string, string | string[] | undefined>> | URLSearchParams;

/** The first value an address gives a name, or null. */
export function param(params: Params, key: string): string | null {
  const value = params instanceof URLSearchParams ? params.get(key) : params[key];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first !== '' ? first : null;
}

const oneOf = <T extends string>(list: readonly T[], value: string | null): T | null =>
  value !== null && (list as readonly string[]).includes(value) ? (value as T) : null;

/** A Monday as `YYYY-MM-DD`, or null. */
export function mondayOf(value: string | null): string | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(day.getTime()) || day.getUTCDay() !== 1 || day.toISOString().slice(0, 10) !== value
    ? null
    : value;
}

export function parseFilters(params: Params): TrackingFilters {
  const weeks = Number(param(params, 'weeks'));
  const prompt = param(params, 'prompt');
  return {
    week: mondayOf(param(params, 'week')),
    engine: oneOf(ENGINES, param(params, 'engine')),
    intent: oneOf(INTENTS, param(params, 'intent')),
    language: oneOf(LANGUAGES, param(params, 'language')),
    prompt: isUuid(prompt) ? prompt.toLowerCase() : null,
    weeks: (TREND_WEEKS as readonly number[]).includes(weeks) ? weeks : DEFAULT_TREND_WEEKS,
    metric: oneOf(TILE_METRICS, param(params, 'metric')) ?? 'mention_rate',
  };
}

/** The address's query for these filters, defaults left out: "?week=2026-11-30&engine=gemini". */
export function filterQuery(filters: TrackingFilters, change: Partial<TrackingFilters> = {}): string {
  const next = { ...filters, ...change };
  const query = new URLSearchParams();
  if (next.week) query.set('week', next.week);
  if (next.engine) query.set('engine', next.engine);
  if (next.intent) query.set('intent', next.intent);
  if (next.language) query.set('language', next.language);
  if (next.prompt) query.set('prompt', next.prompt);
  if (next.weeks !== DEFAULT_TREND_WEEKS) query.set('weeks', String(next.weeks));
  if (next.metric !== 'mention_rate') query.set('metric', next.metric);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

/**
 * What the client switcher carries to another client (F2-15): the same filters and dates. A prompt
 * belongs to one project, so it stays behind.
 */
export function carriedQuery(params: Params): string {
  return filterQuery({ ...parseFilters(params), prompt: null });
}

/** The Monday `weeks` weeks after (or before, when negative) a Monday. */
export function addWeeks(week: string, weeks: number): string {
  return new Date(Date.parse(`${week}T00:00:00Z`) + weeks * 7 * 86_400_000).toISOString().slice(0, 10);
}

/** The Monday of the week (UTC) a moment falls in; weeks run Monday to Sunday. */
export function weekOf(at: Date): string {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const back = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

/**
 * What the Competitors page and a rival's own page show (step 11 section 4.2): a week, an engine and
 * an intent, as on the overview, and the cells of one label.
 */
export interface CompetitorFilters {
  readonly week: string | null;
  readonly engine: Engine | null;
  readonly intent: PromptIntent | null;
  /** The matrix's questions with this label for the client. */
  readonly label: ClientLabel | null;
  /** A rival's cells with this label against the client, on the rival's page. */
  readonly versus: RivalLabel | null;
}

export function parseCompetitorFilters(params: Params): CompetitorFilters {
  const { week, engine, intent } = parseFilters(params);
  const label = param(params, 'label');
  return { week, engine, intent, label: oneOf(CLIENT_LABELS, label), versus: oneOf(RIVAL_LABELS, label) };
}

/** The address of the Competitors page, or of one rival's, with these filters. */
export function competitorsHref(
  projectBase: string,
  filters: Partial<CompetitorFilters> = {},
  rival: string | null = null,
): string {
  const query = new URLSearchParams();
  if (filters.week) query.set('week', filters.week);
  if (filters.engine) query.set('engine', filters.engine);
  if (filters.intent) query.set('intent', filters.intent);
  const label = rival === null ? filters.label : filters.versus;
  if (label) query.set('label', label);
  const text = query.toString();
  return `${projectBase}/competitors${rival === null ? '' : `/${rival}`}${text === '' ? '' : `?${text}`}`;
}

/**
 * The new-brand queue with a name an answer uses and the project does not track (S09-05), in the
 * week of that answer.
 */
export function queueHref(projectBase: string, name: string, week: string | null): string {
  const query = new URLSearchParams(week ? { week, name } : { name });
  return `${projectBase}/competitors?${query.toString()}#new-brands`;
}

/** The name an address asks the queue about: one line, as long as a brand's name can be. */
export function parseAskedName(params: Params): string | null {
  const name = param(params, 'name')?.trim().replace(/\s+/g, ' ') ?? '';
  return name !== '' && name.length <= 120 && !/\p{Cc}/u.test(name) ? name : null;
}

/** What the answers screen lists (F2-17): the answers behind one number. */
export interface AnswersQuery {
  readonly week: string | null;
  readonly engine: Engine | null;
  readonly intent: PromptIntent | null;
  readonly language: Language | null;
  readonly prompt: string | null;
  /** The branded panel's answers instead of the headline's. */
  readonly branded: boolean;
  /** Only answers naming this brand. */
  readonly brand: string | null;
  /** Only answers using this phrase about `brand`. */
  readonly phrase: string | null;
  /** One check's answers (a prompt table cell). */
  readonly check: string | null;
  /** One run of 3 (step 09, F3-05). */
  readonly run: number | null;
  /** Answers with this flag, once extracted (step 09, F3-05 and F3-07). */
  readonly flag: AnswerFlag | null;
  /**
   * The answers of the last 30 days that cite this site, or this page by its id, instead of a week's
   * (step 12, F5-01).
   */
  readonly site: string | null;
  readonly source: string | null;
  readonly page: number;
}

export const ANSWER_FLAGS: readonly AnswerFlag[] = ['cited_not_named', 'named_not_cited', 'no_sources'];

export const ANSWER_FLAG_LABELS: Readonly<Record<AnswerFlag, string>> = {
  cited_not_named: 'Cited but not named',
  named_not_cited: 'Named but not cited',
  no_sources: 'No sources shown',
};

export const ALL_ANSWERS: AnswersQuery = {
  week: null,
  engine: null,
  intent: null,
  language: null,
  prompt: null,
  branded: false,
  brand: null,
  phrase: null,
  check: null,
  run: null,
  flag: null,
  site: null,
  source: null,
  page: 1,
};

/** Longest phrase a link carries; phrases are a few words (SP-20). */
const MAX_PHRASE = 200;

/** Longest name of a cited site: a host name, or a business profile's name after `profile:`. */
const MAX_SITE = 300;

/** A cited site as an address carries it, or null. */
export function parseSite(params: Params): string | null {
  const site = param(params, 'site');
  return site !== null && site.length <= MAX_SITE && !/\p{Cc}/u.test(site) ? site : null;
}

export function parseAnswersQuery(params: Params): AnswersQuery {
  const brand = param(params, 'brand');
  const check = param(params, 'check');
  const phrase = param(params, 'phrase');
  const source = param(params, 'source');
  const page = Number(param(params, 'page'));
  const run = Number(param(params, 'run'));
  const filters = parseFilters(params);
  const within = {
    engine: filters.engine,
    brand: isUuid(brand) ? brand.toLowerCase() : null,
    phrase: isUuid(brand) && phrase !== null && phrase.length <= MAX_PHRASE ? phrase : null,
    run: Number.isInteger(run) && run >= 1 && run <= RUNS_PER_CHECK ? run : null,
    flag: oneOf(ANSWER_FLAGS, param(params, 'flag')),
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
  const cited = {
    source: isUuid(source) ? source.toLowerCase() : null,
    site: isUuid(source) ? null : parseSite(params),
  };
  // A source's answers are those its count was made of, whatever week, question or check an address adds.
  if (cited.source !== null || cited.site !== null) return { ...ALL_ANSWERS, ...within, ...cited };
  return {
    ...ALL_ANSWERS,
    ...within,
    week: filters.week,
    intent: filters.intent,
    language: filters.language,
    prompt: filters.prompt,
    branded: param(params, 'branded') === '1',
    check: isUuid(check) ? check.toLowerCase() : null,
  };
}

/** The address of the answers behind a number, from the project's own address. */
export function answersHref(projectBase: string, query: Partial<AnswersQuery>): string {
  const q = { ...ALL_ANSWERS, ...query };
  const search = new URLSearchParams();
  if (q.week) search.set('week', q.week);
  if (q.engine) search.set('engine', q.engine);
  if (q.intent) search.set('intent', q.intent);
  if (q.language) search.set('language', q.language);
  if (q.prompt) search.set('prompt', q.prompt);
  if (q.branded) search.set('branded', '1');
  if (q.brand) search.set('brand', q.brand);
  if (q.brand && q.phrase) search.set('phrase', q.phrase);
  if (q.check) search.set('check', q.check);
  if (q.run) search.set('run', String(q.run));
  if (q.flag) search.set('flag', q.flag);
  if (q.site) search.set('site', q.site);
  if (q.source) search.set('source', q.source);
  if (q.page > 1) search.set('page', String(q.page));
  const text = search.toString();
  return `${projectBase}/answers${text === '' ? '' : `?${text}`}`;
}
