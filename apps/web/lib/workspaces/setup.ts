import {
  FACT_FIELDS,
  LANGUAGES,
  MARKETS,
  isBrandedPrompt,
  limitOfHint,
  type AliasRule,
  type FactField,
  type Language,
  type LimitKind,
  type Market,
} from '@cq/core';
import {
  readFactsParams,
  readFactsResult,
  readNameCheckParams,
  readNameChecksResult,
  readSiteCheck,
  registeredDomain,
  siteCheckLines,
  siteCheckSummary,
  type CheckLine,
  type FactsResult,
  type NameChecksResult,
  type SiteCheck,
  type SiteVerdict,
} from '@cq/onboarding';
import { PROMPT_INTENTS, type PromptIntent } from '@cq/onboarding/prompts';
import { text } from '../auth/input';
import type { ProjectSetupPayload, SetupAliasPayload, SetupRequestRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { parsePromptText, refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';

/*
 * Guided project setup (step 07 section 4.2, F8-02 to F8-06). The wizard asks the worker through
 * setup requests: a check of each domain and rival, one check of the names it suggests as aliases
 * (Devanagari spellings, everyday words) and one read of the site's facts. The browser asks again
 * every two seconds until each is answered. Saving goes through create_project_setup, which takes
 * each domain and rival from its checked request, never from the browser; everything else is
 * checked here first, as Server Actions are public endpoints.
 */

/** How much one setup may hold; create_project_setup holds to the same. */
export const SETUP_LIMITS = {
  domains: 5,
  rivals: 5,
  aliases: 40,
  contextWords: 10,
  facts: 50,
  prompts: 300,
} as const;

/** How many requests the browser asks about at once. */
export const MAX_ASKED = 20;

/** One line of 1 to `max` characters, its spaces tidied; null for anything else. */
export const SINGLE_LINE = (value: string, max: number): string | null => {
  const clean = value.trim().replace(/\s+/g, ' ');
  return clean.length >= 1 && clean.length <= max && !/\p{Cc}/u.test(clean) ? clean : null;
};

/** Request ids, in lower case: 1 to `max` of them, each a uuid, or null. */
export function uuids(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) return null;
  const out: string[] = [];
  for (const item of value as unknown[]) {
    if (!isUuid(item)) return null;
    out.push(item.toLowerCase());
  }
  return out;
}

// Asking the worker ---------------------------------------------------------------------------------

async function file(
  supabase: AppSupabase,
  workspaceId: string,
  request: { kind: SetupRequestRow['kind']; input: string; params?: Record<string, unknown> },
): Promise<Done<{ id: string }> | Failure> {
  if (!isUuid(workspaceId)) return { ok: false, error: WORKSPACE_MESSAGES.unavailable };
  const { data, error } = await supabase
    .from('setup_requests')
    .insert({ workspace_id: workspaceId, ...request })
    .select('id')
    .single();
  if (error || !data) return refused(error ?? {}, 'Filing a setup check');
  return { ok: true, id: data.id };
}

/** A domain or rival check (F8-02, F8-03): the worker reads what was typed, as typed. */
export async function fileSiteCheck(
  supabase: AppSupabase,
  workspaceId: string,
  input: { kind: unknown; site: unknown },
): Promise<Done<{ id: string }> | Failure> {
  if (input.kind !== 'domain' && input.kind !== 'rival') {
    return { ok: false, error: WORKSPACE_MESSAGES.unavailable };
  }
  const site = SINGLE_LINE(text(input.site), 500);
  if (!site) return { ok: false, error: WORKSPACE_MESSAGES.setupSite };
  return file(supabase, workspaceId, { kind: input.kind, input: site });
}

/** The everyday-word and Devanagari check of the names a setup suggests (F8-04). */
export async function fileNameCheck(
  supabase: AppSupabase,
  workspaceId: string,
  input: { brand: unknown; names: unknown; category: unknown },
): Promise<Done<{ id: string }> | Failure> {
  const brand = SINGLE_LINE(text(input.brand), 120);
  const params = readNameCheckParams({ names: input.names, category: input.category });
  if (!brand || !params) return { ok: false, error: WORKSPACE_MESSAGES.setupInvalid };
  return file(supabase, workspaceId, {
    kind: 'aliases',
    input: brand,
    params: { names: [...params.names], category: params.category },
  });
}

/** The facts read of the client's site: its home, about and pricing pages (F8-05). */
export async function fileFactsRead(
  supabase: AppSupabase,
  workspaceId: string,
  input: { site: unknown },
): Promise<Done<{ id: string }> | Failure> {
  const params = readFactsParams({ site: input.site });
  if (!params) return { ok: false, error: WORKSPACE_MESSAGES.setupSite };
  return file(supabase, workspaceId, { kind: 'facts', input: params.site, params: { site: params.site } });
}

// Reading the answers -------------------------------------------------------------------------------

/** A domain or rival check as the wizard shows it: the verdict, in words. */
export interface SiteCheckView {
  readonly host: string | null;
  /** The registered domain the check ended on: alias and facts suggestions start from it. */
  readonly site: string | null;
  readonly finalHost: string | null;
  /** A rival's product page. */
  readonly path: string | null;
  readonly title: string | null;
  /** What the brand is probably called, from the page title or the domain. */
  readonly name: string | null;
  readonly verdict: SiteVerdict;
  readonly summary: string;
  readonly lines: readonly CheckLine[];
}

/**
 * A setup request's answer. waiting: filed, or being worked on; failed: the worker gave up, or its
 * answer could not be read, and the wizard says so rather than guessing (SP-35).
 */
export type SetupAnswer =
  | { readonly id: string; readonly state: 'waiting' | 'failed' }
  | {
      readonly id: string;
      readonly state: 'done';
      readonly kind: 'domain' | 'rival';
      readonly site: SiteCheckView;
    }
  | {
      readonly id: string;
      readonly state: 'done';
      readonly kind: 'aliases';
      readonly names: NameChecksResult;
    }
  | { readonly id: string; readonly state: 'done'; readonly kind: 'facts'; readonly facts: FactsResult };

/**
 * A brand's likely name: the first part of its page title when that names the domain ("Zoho CRM"
 * from "Zoho CRM - Top-rated Sales CRM Software" on zoho.com), else the domain's name, capitalised.
 */
export function nameFromSite(title: string | null, host: string | null): string | null {
  if (!host) return null;
  const label = registeredDomain(host).split('.')[0] ?? '';
  const bare = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const first = title?.split(/\s+[-–—|·]\s+|\s*[|–—·]\s*|:\s+/)[0]?.trim() ?? '';
  if (
    first !== '' &&
    first.length <= 40 &&
    first.split(/\s+/).length <= 4 &&
    label !== '' &&
    bare(first).includes(bare(label))
  ) {
    return first;
  }
  return label === '' ? null : label.charAt(0).toUpperCase() + label.slice(1);
}

export function siteCheckView(check: SiteCheck): SiteCheckView {
  const ended = check.finalHost ?? check.host;
  return {
    host: check.host,
    site: ended ? registeredDomain(ended) : null,
    finalHost: check.finalHost,
    path: check.path,
    title: check.title,
    name: nameFromSite(check.title, check.host),
    verdict: check.verdict,
    summary: siteCheckSummary(check),
    lines: siteCheckLines(check),
  };
}

export function toSetupAnswer(row: Pick<SetupRequestRow, 'id' | 'kind' | 'state' | 'result'>): SetupAnswer {
  if (row.state === 'pending' || row.state === 'running') return { id: row.id, state: 'waiting' };
  if (row.state !== 'done') return { id: row.id, state: 'failed' };
  switch (row.kind) {
    case 'domain':
    case 'rival': {
      const check = readSiteCheck(row.result);
      return check
        ? { id: row.id, state: 'done', kind: row.kind, site: siteCheckView(check) }
        : { id: row.id, state: 'failed' };
    }
    case 'aliases': {
      const names = readNameChecksResult(row.result);
      return names ? { id: row.id, state: 'done', kind: 'aliases', names } : { id: row.id, state: 'failed' };
    }
    case 'facts': {
      const facts = readFactsResult(row.result);
      return facts ? { id: row.id, state: 'done', kind: 'facts', facts } : { id: row.id, state: 'failed' };
    }
  }
}

/** The answers to the requests the wizard is waiting on, read with the person's session (SP-05). */
export async function readSetupAnswers(
  supabase: AppSupabase,
  workspaceId: string,
  ids: unknown,
): Promise<Done<{ answers: SetupAnswer[] }> | Failure> {
  const asked = uuids(ids, MAX_ASKED);
  if (!isUuid(workspaceId) || !asked) return { ok: false, error: WORKSPACE_MESSAGES.unavailable };
  const { data, error } = await supabase
    .from('setup_requests')
    .select('id, kind, state, result')
    .eq('workspace_id', workspaceId)
    .in('id', asked);
  if (error) return refused(error, 'Reading setup checks');
  return { ok: true, answers: data.map(toSetupAnswer) };
}

// Saving --------------------------------------------------------------------------------------------

/** One confirmed alias, as the wizard sends it. */
export interface SetupAliasDraft {
  readonly alias: string;
  readonly matchCase: boolean;
  readonly contextWords: readonly string[];
}

/** The setup as the person confirmed it, as the wizard sends it. */
export interface SetupDraft {
  readonly brandName: string;
  readonly market: Market;
  /** The project's language: the first of the languages its prompts are in. */
  readonly language: Language;
  /** The own domains' check requests; the first is the primary domain. */
  readonly domains: readonly string[];
  readonly aliases: readonly SetupAliasDraft[];
  readonly rivals: readonly {
    readonly name: string;
    readonly requestId: string;
    readonly aliases: readonly SetupAliasDraft[];
  }[];
  readonly facts: readonly {
    readonly field: FactField;
    readonly value: string;
    readonly source: 'website' | 'user';
    readonly sourceUrl: string | null;
  }[];
  readonly prompts: readonly {
    readonly text: string;
    readonly intent: PromptIntent;
    readonly language: Language;
    readonly schedule: 'weekly' | 'daily';
  }[];
}

export const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const list = (value: unknown, max: number): unknown[] | null =>
  Array.isArray(value) && value.length <= max ? value : null;

export const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;

/** Confirmed aliases as the database takes them; null when one is not an alias. */
export function readAliases(value: unknown): SetupAliasPayload[] | null {
  const items = list(value ?? [], SETUP_LIMITS.aliases);
  if (!items) return null;
  const out: SetupAliasPayload[] = [];
  for (const item of items) {
    const row = record(item);
    const alias = row ? SINGLE_LINE(text(row.alias), 120) : null;
    const words = row ? list(row.contextWords ?? [], SETUP_LIMITS.contextWords) : null;
    if (!row || !alias || !words || (row.matchCase !== undefined && typeof row.matchCase !== 'boolean')) {
      return null;
    }
    const contextWords: string[] = [];
    for (const word of words) {
      const clean = SINGLE_LINE(text(word), 60)?.toLowerCase();
      if (!clean) return null;
      if (!contextWords.includes(clean)) contextWords.push(clean);
    }
    // The same alias twice counts once.
    if (out.some((existing) => existing.alias === alias)) continue;
    out.push({ alias, match_case: row.matchCase === true, context_words: contextWords });
  }
  return out;
}

function readUrl(value: unknown): string | null {
  const raw = text(value).trim();
  if (raw === '' || raw.length > 2000) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The setup as create_project_setup takes it, or null when anything in it is missing, too long or
 * not one of the choices. Whether a prompt is branded is worked out here from the brand's name and
 * the aliases as confirmed (F2-03, the prompt editor's rule), never taken from the browser.
 */
export function readSetupDraft(value: unknown): ProjectSetupPayload | null {
  const draft = record(value);
  if (!draft) return null;
  const brandName = SINGLE_LINE(text(draft.brandName), 120);
  const market = oneOf(MARKETS, draft.market);
  const language = oneOf(LANGUAGES, draft.language);
  const domains = uuids(draft.domains, SETUP_LIMITS.domains);
  const aliases = readAliases(draft.aliases);
  const rivals = list(draft.rivals ?? [], SETUP_LIMITS.rivals);
  const facts = list(draft.facts ?? [], SETUP_LIMITS.facts);
  const prompts = list(draft.prompts ?? [], SETUP_LIMITS.prompts);
  if (!brandName || !market || !language || !domains || !aliases || !rivals || !facts || !prompts)
    return null;
  if (new Set(domains).size !== domains.length) return null;

  // Each brand in a project has its own name: no rival named like the client or another rival.
  const names = new Set([brandName.toLowerCase()]);
  const rivalRows: ProjectSetupPayload['rivals'] = [];
  for (const item of rivals) {
    const row = record(item);
    const name = row ? SINGLE_LINE(text(row.name), 120) : null;
    const requestId = row?.requestId;
    const rivalAliases = row ? readAliases(row.aliases) : null;
    if (!name || !isUuid(requestId) || !rivalAliases || names.has(name.toLowerCase())) return null;
    names.add(name.toLowerCase());
    rivalRows.push({ name, request_id: requestId.toLowerCase(), aliases: rivalAliases });
  }

  const factRows: ProjectSetupPayload['facts'] = [];
  for (const item of facts) {
    const row = record(item);
    const field = row ? oneOf(FACT_FIELDS, row.field) : null;
    const factValue = row ? SINGLE_LINE(text(row.value), 500) : null;
    const source = row ? oneOf(['website', 'user'] as const, row.source) : null;
    if (!row || !field || !factValue || !source) return null;
    const sourceUrl = source === 'website' ? readUrl(row.sourceUrl) : null;
    if (source === 'website' && !sourceUrl) return null;
    factRows.push({ field, value: factValue, source, source_url: sourceUrl });
  }

  const rules: AliasRule[] = [
    { alias: brandName },
    ...aliases.map((alias) => ({ alias: alias.alias, matchCase: alias.match_case })),
  ];
  const promptRows: ProjectSetupPayload['prompts'] = [];
  const seen = new Set<string>();
  for (const item of prompts) {
    const row = record(item);
    const promptText = row ? parsePromptText(row.text) : null;
    const intent = row ? oneOf(PROMPT_INTENTS, row.intent) : null;
    const promptLanguage = row ? oneOf(LANGUAGES, row.language) : null;
    const schedule = row ? oneOf(['weekly', 'daily'] as const, row.schedule ?? 'weekly') : null;
    if (!row || !promptText || !intent || !promptLanguage || !schedule) return null;
    // The same question twice is tracked once.
    const key = promptText.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    promptRows.push({
      text: promptText,
      intent,
      language: promptLanguage,
      schedule,
      is_branded: isBrandedPrompt(promptText, rules),
    });
  }

  return {
    brand_name: brandName,
    market,
    language,
    domains: domains.map((id) => ({ request_id: id })),
    aliases,
    rivals: rivalRows,
    facts: factRows,
    prompts: promptRows,
  };
}

export type SetupSaveFailure = Failure & {
  /** The plan limit the setup ran into, for the upgrade prompt (F8-08). */
  readonly limit?: LimitKind;
};

/** "Start tracking": the project, its domains, brands, aliases, facts and prompts, in one go. */
export async function saveProjectSetup(
  supabase: AppSupabase,
  workspaceId: string,
  draft: unknown,
): Promise<Done<{ projectId: string }> | SetupSaveFailure> {
  if (!isUuid(workspaceId)) return { ok: false, error: WORKSPACE_MESSAGES.unavailable };
  const setup = readSetupDraft(draft);
  if (!setup) return { ok: false, error: WORKSPACE_MESSAGES.setupInvalid };
  const { data, error } = await supabase.rpc('create_project_setup', {
    p_workspace_id: workspaceId,
    p_setup: setup,
  });
  if (error || !data) {
    const failure = refused(error ?? {}, 'Saving guided setup');
    const limit = limitOfHint(error?.hint);
    return limit ? { ...failure, limit } : failure;
  }
  return { ok: true, projectId: data };
}
