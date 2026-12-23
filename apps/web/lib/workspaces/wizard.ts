import { mdcForPrompts, type FactField, type Language, type Market } from '@cq/core';
import {
  namesToCheck,
  suggestAliases,
  withNameChecks,
  type AliasInput,
  type AliasSource,
  type NameCheck,
} from '@cq/onboarding/aliases';
import {
  brandedBy,
  suggestPrompts,
  type PromptInput,
  type PromptIntent,
  type PromptSuggestion,
} from '@cq/onboarding/prompts';
import type { FactsResult, NameChecksResult } from '@cq/onboarding';
import type { AuditStart } from '../audits/start';
import { WORKSPACE_MESSAGES } from './messages';
import type { SetupAnswer, SetupDraft, SiteCheckView } from './setup';

/*
 * The guided setup wizard's logic (step 07 section 4.2), apart from React so it can be tested. The
 * browser imports this: it may use only the onboarding package's alias and prompt suggestions,
 * which are pure, and types. Suggestions are worked out again from what is typed each time; the
 * person's choices (ticked, edited, added) are kept beside them, keyed so they survive.
 */

// Languages -----------------------------------------------------------------------------------------

/** The prototype's language choices: a project is in one language, or in English and Hinglish. */
export const LANGUAGE_CHOICES = [
  { value: 'en', label: 'English', languages: ['en'] },
  { value: 'hi', label: 'Hindi', languages: ['hi'] },
  { value: 'hinglish', label: 'Hinglish', languages: ['hinglish'] },
  { value: 'en+hinglish', label: 'English and Hinglish', languages: ['en', 'hinglish'] },
] as const satisfies readonly { value: string; label: string; languages: readonly Language[] }[];

export type LanguageChoice = (typeof LANGUAGE_CHOICES)[number]['value'];

export function languagesOf(choice: LanguageChoice): readonly Language[] {
  return LANGUAGE_CHOICES.find((option) => option.value === choice)?.languages ?? ['en'];
}

/** Devanagari spellings matter where answers may be in Hindi: India, or Hindi prompts. */
export const wantsDevanagari = (market: Market, languages: readonly Language[]): boolean =>
  market === 'IN' || languages.includes('hi');

/** A brand's domains, its own first, as the database takes them (SETUP_LIMITS). */
export const MAX_DOMAINS = 5;
/** A project's rivals, in guided setup and after it (F8-03, S11-11). */
export const MAX_RIVALS = 5;

// Requests to the worker ----------------------------------------------------------------------------

/** A request the wizard filed: its id once filed, or the refusal in words. */
export interface Filed {
  readonly id: string | null;
  readonly error: string | null;
  /** When it was filed (milliseconds), for the "still checking" and give-up states. */
  readonly filedAt: number;
}

export const UNREACHABLE = 'We could not reach CiteQuotient just now. Try again in a minute.';

/** A request about to be filed. Requests are filed from event handlers, never during render. */
export const freshFiled = (): Filed => ({ id: null, error: null, filedAt: Date.now() });

/** Files a request: stored as filing, then as filed or refused; `tick` marks when it settled. */
export async function fileRequest(
  run: () => Promise<{ readonly id?: string; readonly error?: string }>,
  store: (filed: Filed) => void,
  tick: (now: number) => void,
): Promise<void> {
  const pending = freshFiled();
  store(pending);
  let filed: Filed;
  try {
    const result = await run();
    filed = result.id
      ? { id: result.id, error: null, filedAt: Date.now() }
      : { ...pending, error: result.error ?? WORKSPACE_MESSAGES.unavailable };
  } catch {
    filed = { ...pending, error: UNREACHABLE };
  }
  store(filed);
  tick(Date.now());
}

export type Answers = Readonly<Record<string, SetupAnswer>>;

/**
 * filing: on its way; refused: not filed (the reason is in `error`); waiting: filed, no answer yet;
 * slow: still no answer after a while; failed: the worker gave up, or no answer came in time, and
 * the wizard shows it as not checked (SP-35); done: answered.
 */
export type RequestStatus = 'filing' | 'refused' | 'waiting' | 'slow' | 'failed' | 'done';

export const POLL_MS = 2_000;
export const SLOW_MS = 20_000;
export const GIVE_UP_MS = 120_000;

export function statusOf(filed: Filed, answers: Answers, now: number): RequestStatus {
  if (filed.error !== null) return 'refused';
  if (filed.id === null) return 'filing';
  const answer = answers[filed.id];
  if (answer?.state === 'done') return 'done';
  if (answer?.state === 'failed') return 'failed';
  const waited = now - filed.filedAt;
  return waited > GIVE_UP_MS ? 'failed' : waited > SLOW_MS ? 'slow' : 'waiting';
}

/** A domain or rival check, once answered. */
export function siteOf(filed: Filed | null, answers: Answers): SiteCheckView | null {
  const answer = filed?.id ? answers[filed.id] : undefined;
  return answer?.state === 'done' && (answer.kind === 'domain' || answer.kind === 'rival')
    ? answer.site
    : null;
}

/** The name checks, once answered. */
export function namesOf(filed: Filed | null, answers: Answers): NameChecksResult | null {
  const answer = filed?.id ? answers[filed.id] : undefined;
  return answer?.state === 'done' && answer.kind === 'aliases' ? answer.names : null;
}

/** The facts read, once answered. */
export function factsOf(filed: Filed | null, answers: Answers): FactsResult | null {
  const answer = filed?.id ? answers[filed.id] : undefined;
  return answer?.state === 'done' && answer.kind === 'facts' ? answer.facts : null;
}

/** The requests still worth asking about, at most `max`. */
export function waitingIds(
  filed: readonly (Filed | null | undefined)[],
  answers: Answers,
  now: number,
  max = 20,
): string[] {
  const ids = new Set<string>();
  for (const item of filed) {
    if (!item?.id) continue;
    const status = statusOf(item, answers, now);
    if (status === 'waiting' || status === 'slow') ids.add(item.id);
  }
  return [...ids].slice(0, max);
}

/** What asking the worker needs of the page around it. */
export interface AskDeps {
  readonly read: (ids: readonly string[]) => Promise<{ readonly answers?: readonly SetupAnswer[] }>;
  readonly wait: (ms: number) => Promise<void>;
  /** False once the person has left the page, or asked something newer. */
  readonly live: () => boolean;
}

/** One request, from filing it to the worker's answer. */
export interface Asked {
  readonly filed: Filed;
  readonly status: RequestStatus;
  readonly answers: Answers;
}

/**
 * Files a request and asks for its answer every two seconds until there is one, or until the
 * give-up time, when it counts as not checked (SP-35). `show` gets every change. Null when nobody
 * waits for it any more.
 */
export async function askWorker(
  file: () => Promise<{ readonly id?: string; readonly error?: string }>,
  deps: AskDeps,
  show: (asked: Asked) => void,
): Promise<Asked | null> {
  let answers: Answers = {};
  let filed = freshFiled();
  const now = (): Asked => ({ filed, status: statusOf(filed, answers, Date.now()), answers });
  await fileRequest(
    file,
    (next) => {
      filed = next;
      if (deps.live()) show(now());
    },
    () => undefined,
  );
  for (;;) {
    if (!deps.live()) return null;
    const asked = now();
    show(asked);
    const waiting = waitingIds([filed], answers, Date.now());
    if (waiting.length === 0) return asked;
    await deps.wait(POLL_MS);
    try {
      const fresh = (await deps.read(waiting)).answers ?? [];
      answers = { ...answers, ...Object.fromEntries(fresh.map((answer) => [answer.id, answer])) };
    } catch {
      // The connection dropped: asked again in two seconds.
    }
  }
}

// Aliases -------------------------------------------------------------------------------------------

export const ALIAS_SOURCE_WORDS: Readonly<Record<AliasSource, string>> = {
  brand_name: 'Brand name',
  site_title: 'Site title',
  domain: 'Domain',
  answers: 'Named in the audit’s answers',
  transliteration: 'Devanagari transliteration, suggested',
};

/** One alias as the wizard lists it. */
export interface AliasRow {
  readonly key: string;
  readonly alias: string;
  readonly devanagari: boolean;
  /** Where it came from, in words. */
  readonly source: string;
  /** An everyday word: counted only near one of its context words. */
  readonly generic: boolean;
  readonly matchCase: boolean;
  readonly contextWords: readonly string[];
  /** The context words as typed, for the field. */
  readonly contextText: string;
  readonly on: boolean;
  /** Added by the person, not suggested. */
  readonly manual: boolean;
  /** The brand's own name: it always counts, so it cannot be unticked. */
  readonly own: boolean;
}

/** What the person changed about an alias: ticked or not, its context words as typed. */
export interface AliasChoice {
  readonly on?: boolean;
  readonly contextText?: string;
}

const DEVANAGARI = /[\u0900-\u097F]/u;

export const aliasKey = (alias: string): string =>
  alias.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** The name checks the worker answered for one brand's names. */
export function checksFor(input: AliasInput, result: NameChecksResult | null): NameCheck[] | null {
  if (!result) return null;
  const asked = new Set(namesToCheck(input).map(aliasKey));
  return result.names.filter((check) => asked.has(aliasKey(check.name)));
}

/**
 * One brand's aliases: the suggestions (ticked unless the person unticked them) and the ones the
 * person added. The brand's own name comes first and stays ticked: the alias matcher counts it
 * anyway, and an alias of the same spelling replaces it with its own rules, which is how an
 * everyday name ("Plum") gets its context words.
 */
export function aliasRows(
  input: AliasInput,
  checks: readonly NameCheck[] | null,
  options: { readonly devanagari: boolean },
  choices: Readonly<Record<string, AliasChoice>>,
  added: readonly string[],
): AliasRow[] {
  const own = aliasKey(input.name);
  const suggested = checks
    ? withNameChecks(suggestAliases(input), checks, input.category)
    : suggestAliases(input);
  const rows: AliasRow[] = [];
  for (const suggestion of suggested) {
    const key = aliasKey(suggestion.alias);
    if (key === '' || rows.some((row) => row.key === key)) continue;
    if (suggestion.script === 'devanagari' && !options.devanagari) continue;
    const choice = choices[key];
    const contextText = choice?.contextText ?? suggestion.contextWords.join(', ');
    const row: AliasRow = {
      key,
      alias: suggestion.alias,
      // A name found in an audit's answers may be in Devanagari as well.
      devanagari: suggestion.script === 'devanagari' || DEVANAGARI.test(suggestion.alias),
      source: key === own ? 'The brand name: always counts' : ALIAS_SOURCE_WORDS[suggestion.source],
      generic: suggestion.generic,
      matchCase: suggestion.matchCase,
      contextWords: readContextWords(contextText),
      contextText,
      on: key === own ? true : (choice?.on ?? true),
      manual: false,
      own: key === own,
    };
    if (row.own) rows.unshift(row);
    else rows.push(row);
  }
  for (const alias of added) {
    const key = aliasKey(alias);
    if (key === '' || rows.some((row) => row.key === key)) continue;
    rows.push({
      key,
      alias,
      devanagari: DEVANAGARI.test(alias),
      source: 'Added by you',
      generic: false,
      matchCase: false,
      contextWords: [],
      contextText: '',
      on: choices[key]?.on ?? true,
      manual: true,
      own: false,
    });
  }
  return rows;
}

/** Whether a ticked everyday word still lacks the context words it needs. */
export const lacksContext = (rows: readonly AliasRow[]): boolean =>
  rows.some((row) => row.on && row.generic && row.contextWords.length === 0);

export const NEEDS_CONTEXT = 'Give each everyday word at least one context word, or untick it.';

/** "beauty, skincare" from what was typed: lower case, each once, at most ten. */
export function readContextWords(typed: string): string[] {
  const out: string[] = [];
  for (const word of typed.split(',')) {
    const clean = word.trim().replace(/\s+/g, ' ').toLowerCase();
    if (clean !== '' && clean.length <= 60 && !out.includes(clean)) out.push(clean);
  }
  return out.slice(0, 10);
}

// Facts ---------------------------------------------------------------------------------------------

export interface FactRow {
  readonly key: string;
  readonly field: FactField;
  readonly value: string;
  readonly source: 'website' | 'user';
  /** The page a website fact was read from. */
  readonly sourceUrl: string | null;
  /** The model was sure of it; unsure facts start unticked ("Not sure: check"). */
  readonly sure: boolean;
  readonly on: boolean;
  readonly edited: boolean;
  readonly manual: boolean;
}

export interface FactChoice {
  readonly on?: boolean;
  readonly value?: string;
}

/**
 * The facts sheet: what the model read from the site, as the person ticked and edited it, then the
 * facts they added. An edited fact is theirs (source "user"); an untouched one keeps its page.
 */
export function factRows(
  result: FactsResult | null,
  choices: Readonly<Record<string, FactChoice>>,
  added: readonly { readonly field: FactField; readonly value: string }[],
): FactRow[] {
  const rows: FactRow[] = (result?.facts ?? []).map((fact, index) => {
    const key = `site:${index}`;
    const choice = choices[key];
    const value = choice?.value ?? fact.value;
    const edited = value.trim().replace(/\s+/g, ' ') !== fact.value;
    return {
      key,
      field: fact.field,
      value,
      source: edited ? 'user' : 'website',
      sourceUrl: edited ? null : fact.sourceUrl,
      sure: fact.sure,
      on: choice?.on ?? fact.sure,
      edited,
      manual: false,
    };
  });
  added.forEach((fact, index) => {
    rows.push({
      key: `added:${index}`,
      field: fact.field,
      value: fact.value,
      source: 'user',
      sourceUrl: null,
      sure: true,
      on: true,
      edited: false,
      manual: true,
    });
  });
  return rows;
}

/** "corvana.com/pricing" for https://www.corvana.com/pricing. */
export function displayUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
    return `${parsed.hostname.replace(/^www\./, '')}${path}`;
  } catch {
    return url;
  }
}

// Prompts -------------------------------------------------------------------------------------------

export type Schedule = 'weekly' | 'daily';

export interface PromptRow {
  readonly key: string;
  readonly text: string;
  readonly intent: PromptIntent;
  readonly language: Language;
  /** Names the client, so it is kept out of the headline numbers (F2-03). */
  readonly branded: boolean;
  readonly on: boolean;
  readonly schedule: Schedule;
  readonly manual: boolean;
}

export interface PromptChoice {
  readonly on?: boolean;
  readonly schedule?: Schedule;
}

export interface AddedPrompt {
  readonly text: string;
  readonly intent: PromptIntent;
  readonly language: Language;
}

export const promptKey = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase();

/** The part of an audit that prompts can start from. */
export type AuditedQuestions = Pick<AuditStart, 'market' | 'language' | 'questions'>;

/** Whether an audit's questions fit the project: they were written for its market and language. */
export const questionsFit = (
  input: Pick<PromptInput, 'market' | 'languages'>,
  audit: AuditedQuestions | null,
): audit is AuditedQuestions =>
  audit !== null &&
  audit.questions.length > 0 &&
  audit.market === input.market &&
  input.languages.includes(audit.language);

/**
 * The prompts a setup starts from (F8-06): the questions of the brand's audit, where they fit, and
 * the intent templates otherwise, also for a language the audit did not ask in.
 */
export function startingPrompts(input: PromptInput, audit: AuditedQuestions | null): PromptSuggestion[] {
  if (!questionsFit(input, audit)) return suggestPrompts(input);
  const others = input.languages.filter((language) => language !== audit.language);
  return [
    ...suggestPrompts({ ...input, languages: [audit.language], auditQuestions: audit.questions }),
    ...(others.length > 0 ? suggestPrompts({ ...input, languages: others }) : []),
  ];
}

/** The suggested prompts, ticked and weekly unless the person changed them, then their own. */
export function promptRows(
  input: PromptInput,
  choices: Readonly<Record<string, PromptChoice>>,
  added: readonly AddedPrompt[],
  audit: AuditedQuestions | null = null,
): PromptRow[] {
  const rows: PromptRow[] = [];
  const push = (prompt: AddedPrompt, branded: boolean, manual: boolean) => {
    const key = promptKey(prompt.text);
    if (key === '' || rows.some((row) => row.key === key)) return;
    const choice = choices[key];
    rows.push({
      key,
      text: prompt.text.trim().replace(/\s+/g, ' '),
      intent: prompt.intent,
      language: prompt.language,
      branded,
      on: choice?.on ?? true,
      schedule: choice?.schedule ?? 'weekly',
      manual,
    });
  };
  for (const suggestion of startingPrompts(input, audit)) push(suggestion, suggestion.branded, false);
  for (const prompt of added) push(prompt, brandedBy(prompt.text, input.brand, input.aliases ?? []), true);
  return rows;
}

/** What the plan has left, as the wizard shows it: null when nothing limits it. */
export interface PlanRoom {
  readonly name: string;
  readonly promptsLeft: number | null;
  /** Daily prompts left; 0 on plans without daily runs. */
  readonly dailyLeft: number | null;
  /** Whether the plan runs prompts daily at all (Growth; Scale's custom limits). */
  readonly daily: boolean;
}

export interface PromptTally {
  readonly selected: number;
  readonly nonBranded: number;
  readonly daily: number;
  /** How many more are selected than the plan has left; 0 when they fit. */
  readonly over: number;
  readonly dailyOver: number;
  /** The change in points that would count as real for this many non-branded prompts (F2-05). */
  readonly mdcPoints: number | null;
}

export function tallyPrompts(rows: readonly PromptRow[], room: PlanRoom): PromptTally {
  const on = rows.filter((row) => row.on);
  const nonBranded = on.filter((row) => !row.branded).length;
  const daily = on.filter((row) => row.schedule === 'daily').length;
  const mdc = mdcForPrompts({ prompts: Math.max(nonBranded, 1) });
  return {
    selected: on.length,
    nonBranded,
    daily,
    over: room.promptsLeft === null ? 0 : Math.max(0, on.length - room.promptsLeft),
    dailyOver: room.dailyLeft === null ? 0 : Math.max(0, daily - room.dailyLeft),
    mdcPoints: mdc === null ? null : mdc * 100,
  };
}

// The draft -----------------------------------------------------------------------------------------

/** The ticked aliases. The brand's own name goes only when it has rules of its own to carry. */
export const confirmedAliases = (rows: readonly AliasRow[]): SetupDraft['aliases'] =>
  rows
    .filter((row) => row.on && (!row.own || row.generic || row.matchCase))
    .map((row) => ({
      alias: row.alias,
      matchCase: row.matchCase,
      contextWords: row.generic ? row.contextWords : [],
    }));

/** What "Start tracking" sends: only what is ticked. */
export function setupDraft(input: {
  readonly brandName: string;
  readonly market: Market;
  readonly languages: readonly Language[];
  readonly domains: readonly string[];
  readonly aliases: readonly AliasRow[];
  readonly rivals: readonly {
    readonly name: string;
    readonly requestId: string;
    readonly aliases: readonly AliasRow[];
  }[];
  readonly facts: readonly FactRow[];
  readonly prompts: readonly PromptRow[];
}): SetupDraft {
  return {
    brandName: input.brandName.trim(),
    market: input.market,
    language: input.languages[0] ?? 'en',
    domains: input.domains,
    aliases: confirmedAliases(input.aliases),
    rivals: input.rivals.map((rival) => ({
      name: rival.name.trim(),
      requestId: rival.requestId,
      aliases: confirmedAliases(rival.aliases),
    })),
    facts: input.facts
      .filter((fact) => fact.on && fact.value.trim() !== '')
      .map((fact) => ({
        field: fact.field,
        value: fact.value.trim(),
        source: fact.source,
        sourceUrl: fact.sourceUrl,
      })),
    prompts: input.prompts
      .filter((prompt) => prompt.on)
      .map((prompt) => ({
        text: prompt.text,
        intent: prompt.intent,
        language: prompt.language,
        schedule: prompt.schedule,
      })),
  };
}
