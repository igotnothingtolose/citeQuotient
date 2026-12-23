import { aliasScript, isBrandedPrompt, type AliasRule } from '@cq/core';
import { fold } from '@cq/extraction/text';
import { MAX_ALIAS_LENGTH } from '@cq/onboarding';
import { text } from '../auth/input';
import type { BrandAliasRow, BrandRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';
import { readContextWords } from './wizard';

/*
 * The names a project's brands go by after setup (step 08 section 4.2, F2-03; step 11 sections 4.3
 * and 4.6, F4-09 and F4-12): Project setup's Aliases and Rivals cards add, change and remove them.
 * A name that is also an everyday word counts only with its own capitals, or only near one of its
 * context words. A name another brand of the project goes by is refused, because a name two brands
 * share counts for neither (S05-03). Every change has step 05 match the project's past answers
 * again.
 *
 * A change of the client's names also marks the project's prompts branded or not again, by the same
 * rule as the prompt editor. A prompt that moves leaves or joins the headline numbers at its next
 * check, where the chart marks the restart (decision S08-03). The scheduler applies the rule again
 * before each check, so a change made any other way is caught too.
 */

/** One of a brand's names besides its own, with the rules it counts by. */
export type BrandAlias = Pick<BrandAliasRow, 'id' | 'alias' | 'match_case' | 'context_words' | 'script'>;

/** A brand of the project with its names. */
export interface TrackedBrand extends Pick<BrandRow, 'id' | 'name' | 'role' | 'parent_brand_id' | 'source'> {
  readonly aliases: readonly BrandAlias[];
}

/** The project's brands with their names, the client first; none when it is not in this workspace. */
export async function fetchTrackedBrands(
  supabase: AppSupabase,
  workspaceId: string,
  projectId: string,
): Promise<TrackedBrand[]> {
  const { data: brands, error } = await supabase
    .from('brands')
    .select('id, name, role, parent_brand_id, source')
    .eq('workspace_id', workspaceId)
    .eq('project_id', projectId)
    .order('role')
    .order('name');
  if (error) throw new Error(`Could not read brands: ${error.message}`);
  if (brands.length === 0) return [];
  const { data: aliases, error: aliasError } = await supabase
    .from('brand_aliases')
    .select('id, brand_id, alias, match_case, context_words, script')
    .in(
      'brand_id',
      brands.map((brand) => brand.id),
    )
    .order('created_at')
    .order('alias');
  if (aliasError) throw new Error(`Could not read aliases: ${aliasError.message}`);
  return brands.map((brand) => ({
    ...brand,
    aliases: aliases
      .filter((alias) => alias.brand_id === brand.id)
      .map(({ brand_id: _brand, ...alias }) => alias),
  }));
}

/** The project's client; its products kept apart are client brands with a parent. */
export const clientOf = <B extends Pick<BrandRow, 'role' | 'parent_brand_id'>>(
  brands: readonly B[],
): B | null => brands.find((brand) => brand.role === 'client' && brand.parent_brand_id === null) ?? null;

/** Whether two names are one to the alias matcher: case, accents and apostrophes aside. */
export const sameName = (a: string, b: string): boolean => fold(a).trim() === fold(b).trim();

/** The brand that goes by a name already, if any. */
export const ownerOf = <B extends Pick<TrackedBrand, 'name' | 'aliases'>>(
  brands: readonly B[],
  name: string,
): B | null =>
  brands.find(
    (brand) => sameName(brand.name, name) || brand.aliases.some((alias) => sameName(alias.alias, name)),
  ) ?? null;

/** Why a name another brand goes by is refused. */
export const sharedName = (name: string, owner: Pick<BrandRow, 'name'>): string =>
  sameName(name, owner.name)
    ? `This project already tracks ${owner.name}.`
    : `“${name}” already counts as ${owner.name}. A name two brands share counts for neither.`;

// What the cards list --------------------------------------------------------------------------------

/** One of a brand's names as Project setup lists it. */
export interface NameItem {
  /** Null for the brand's own name while it has no rules of its own. */
  readonly id: string | null;
  readonly name: string;
  /** The brand's own name: it always counts, so it can be given rules but not removed. */
  readonly own: boolean;
  readonly matchCase: boolean;
  readonly contextWords: readonly string[];
  /** Its rules in words; empty when it counts wherever an answer names it. */
  readonly rules: string;
  readonly devanagari: boolean;
}

/** "with these exact capitals, near “crm” or “sales”": when a name with rules counts. */
export function rulesWords(rules: {
  readonly matchCase: boolean;
  readonly contextWords: readonly string[];
}): string {
  const words = rules.contextWords.map((word) => `“${word}”`);
  const near = words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0];
  return [rules.matchCase ? 'with these exact capitals' : null, near ? `near ${near}` : null]
    .filter((part) => part !== null)
    .join(', ');
}

/**
 * A brand's names, its own first. An alias spelled like the brand's own name carries that name's
 * rules, as the alias matcher reads it.
 */
export function nameItems(brand: Pick<TrackedBrand, 'name' | 'aliases'>): NameItem[] {
  const item = (alias: BrandAlias | undefined, name: string, own: boolean): NameItem => {
    const rules = { matchCase: alias?.match_case ?? false, contextWords: alias?.context_words ?? [] };
    return {
      id: alias?.id ?? null,
      name,
      own,
      ...rules,
      rules: rulesWords(rules),
      devanagari: aliasScript(name) === 'devanagari',
    };
  };
  const own = brand.aliases.find((alias) => sameName(alias.alias, brand.name));
  return [
    item(own, brand.name, true),
    ...brand.aliases.filter((alias) => alias !== own).map((alias) => item(alias, alias.alias, false)),
  ];
}

// Prompts that name the client ------------------------------------------------------------------------

/** How many of the project's prompts a change of the client's names moved. */
export interface Remarked {
  /** Prompts that now name the client and leave the headline numbers. */
  readonly branded: number;
  /** Prompts that no longer name the client and join the headline numbers. */
  readonly unbranded: number;
}

/** Marks a project's current prompts branded or not by these names; returns what moved. */
export async function remarkProjectPrompts(
  supabase: AppSupabase,
  projectId: string,
  names: readonly AliasRule[],
): Promise<Remarked> {
  const { data: prompts, error } = await supabase
    .from('prompts')
    .select('id, text, is_branded')
    .eq('project_id', projectId)
    .is('superseded_at', null);
  if (error) throw new Error(`Could not read prompts: ${error.message}`);
  let branded = 0;
  let unbranded = 0;
  for (const prompt of prompts) {
    const marked = isBrandedPrompt(prompt.text, names);
    if (marked === prompt.is_branded) continue;
    const { error: updateError } = await supabase
      .from('prompts')
      .update({ is_branded: marked })
      .eq('id', prompt.id)
      .is('superseded_at', null);
    // A prompt edited a moment ago is left to the scheduler, which marks it before its check.
    if (updateError) continue;
    if (marked) branded += 1;
    else unbranded += 1;
  }
  return { branded, unbranded };
}

/** The client's names as prompts are marked by them: its products' names count too, as in the scheduler. */
const clientRules = (brands: readonly TrackedBrand[]): AliasRule[] =>
  brands
    .filter((brand) => brand.role === 'client')
    .flatMap((brand) => [
      { alias: brand.name },
      ...brand.aliases.map((alias) => ({ alias: alias.alias, matchCase: alias.match_case })),
    ]);

export const UNMOVED: Remarked = { branded: 0, unbranded: 0 };

/** Marks the prompts again by the names of the brands as they are now. */
export const remarkForBrands = (
  supabase: AppSupabase,
  projectId: string,
  brands: readonly TrackedBrand[],
): Promise<Remarked> => remarkProjectPrompts(supabase, projectId, clientRules(brands));

// Changing a name --------------------------------------------------------------------------------------

/** An alias as typed: one line, 1 to 120 characters, spaces tidied. */
export function parseAlias(value: unknown): string | null {
  const alias = text(value).trim().replace(/\s+/g, ' ').normalize('NFC');
  return alias.length >= 1 && alias.length <= MAX_ALIAS_LENGTH && !/\p{Cc}/u.test(alias) ? alias : null;
}

export interface NameChange extends Remarked {
  readonly change: 'added' | 'changed' | 'removed';
  readonly alias: string;
  readonly matchCase: boolean;
  readonly contextWords: readonly string[];
  /** The brand the name counts for. */
  readonly brand: Pick<TrackedBrand, 'name' | 'role' | 'parent_brand_id'>;
}

/** Marks the prompts again once a client brand's names have changed; a rival's name marks none. */
async function remarked(
  supabase: AppSupabase,
  projectId: string,
  brands: readonly TrackedBrand[],
  brand: TrackedBrand,
  aliases: readonly BrandAlias[],
): Promise<Remarked> {
  if (brand.role !== 'client') return UNMOVED;
  const after = brands.map((row) => (row.id === brand.id ? { ...row, aliases } : row));
  return remarkForBrands(supabase, projectId, after);
}

export interface ProductAdded extends Remarked {
  readonly name: string;
  /** The brand it is a product of. */
  readonly parent: Pick<TrackedBrand, 'name' | 'role'>;
}

/**
 * Keeps a product apart from its brand (section 4.5: "Corvana" and "Corvana Desk"): it counts as a
 * brand of its own from here on, past answers included, and records whose product it is.
 */
export async function addProduct(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; brandId: unknown; name: unknown },
): Promise<Done<ProductAdded> | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const name = parseAlias(input.name);
  if (!name) return { ok: false, error: WORKSPACE_MESSAGES.aliasText };
  const brands = await fetchTrackedBrands(supabase, workspaceId, input.projectId);
  if (brands.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const parent = brands.find((brand) => brand.id === input.brandId);
  if (!parent) return { ok: false, error: WORKSPACE_MESSAGES.mergeBrand };
  if (parent.parent_brand_id !== null) return { ok: false, error: WORKSPACE_MESSAGES.mergeProduct };
  const owner = ownerOf(brands, name);
  if (owner) return { ok: false, error: sharedName(name, owner) };

  const { data, error } = await supabase
    .from('brands')
    .insert({
      workspace_id: workspaceId,
      project_id: input.projectId,
      name,
      role: parent.role,
      parent_brand_id: parent.id,
    })
    .select('id, name, role, parent_brand_id, source')
    .single();
  if (error) {
    if (error.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.brandNameTaken };
    return refused(error, 'Keeping a product apart');
  }
  const product: TrackedBrand = { ...data, aliases: [] };
  return {
    ok: true,
    name,
    parent,
    ...(await remarked(supabase, input.projectId, [...brands, product], product, [])),
  };
}

/** Adds a name to a brand, or changes the rules of one it goes by. */
export async function saveName(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; brandId: unknown; alias: unknown; matchCase: unknown; contextWords?: unknown },
): Promise<Done<NameChange> | Failure> {
  if (!isUuid(input.projectId) || !isUuid(input.brandId))
    return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const alias = parseAlias(input.alias);
  if (!alias) return { ok: false, error: WORKSPACE_MESSAGES.aliasText };
  const matchCase = input.matchCase === 'on' || input.matchCase === true;
  const contextWords = readContextWords(text(input.contextWords));

  const brands = await fetchTrackedBrands(supabase, workspaceId, input.projectId);
  const brandId = input.brandId.toLowerCase();
  const brand = brands.find((row) => row.id === brandId);
  if (!brand) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const owner = ownerOf(brands, alias);
  if (owner && owner !== brand) return { ok: false, error: sharedName(alias, owner) };

  const plain = !matchCase && contextWords.length === 0;
  const own = sameName(brand.name, alias);
  const known = brand.aliases.find((row) => sameName(row.alias, alias));
  const unchanged = known
    ? known.alias === alias &&
      known.match_case === matchCase &&
      known.context_words.join() === contextWords.join()
    : own && plain;
  if (unchanged)
    return {
      ok: false,
      error:
        brand.role === 'client'
          ? WORKSPACE_MESSAGES.aliasTaken
          : `“${alias}” already counts as ${brand.name}.`,
    };

  const values = {
    alias,
    script: aliasScript(alias),
    match_case: matchCase,
    context_words: contextWords,
  };
  const columns = 'id, alias, match_case, context_words, script';
  const table = supabase.from('brand_aliases');
  // The brand's own name counts by itself, so it is written down only while it has rules.
  const write =
    known && own && plain
      ? await table.delete().eq('id', known.id).eq('brand_id', brand.id).select(columns)
      : known
        ? await table.update(values).eq('id', known.id).eq('brand_id', brand.id).select(columns)
        : await table.insert({ workspace_id: workspaceId, brand_id: brand.id, ...values }).select(columns);
  if (write.error) {
    if (write.error.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.aliasChanged };
    return refused(write.error, 'Saving an alias');
  }
  const row = write.data[0];
  if (!row) return { ok: false, error: WORKSPACE_MESSAGES.aliasChanged };
  const rest = brand.aliases.filter((existing) => existing !== known);
  return {
    ok: true,
    change: known || own ? 'changed' : 'added',
    alias,
    matchCase,
    contextWords,
    brand,
    ...(await remarked(supabase, input.projectId, brands, brand, own && plain ? rest : [...rest, row])),
  };
}

/** Takes a name off a brand. */
export async function removeName(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; aliasId: unknown },
): Promise<Done<NameChange> | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  if (!isUuid(input.aliasId)) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const aliasId = input.aliasId.toLowerCase();
  const brands = await fetchTrackedBrands(supabase, workspaceId, input.projectId);
  if (brands.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const brand = brands.find((row) => row.aliases.some((alias) => alias.id === aliasId));
  const target = brand?.aliases.find((alias) => alias.id === aliasId);
  if (!brand || !target) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const { data: removed, error } = await supabase
    .from('brand_aliases')
    .delete()
    .eq('id', target.id)
    .eq('brand_id', brand.id)
    .select('id');
  if (error) return refused(error, 'Removing an alias');
  if (removed.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const aliases = brand.aliases.filter((alias) => alias !== target);
  return {
    ok: true,
    change: 'removed',
    alias: target.alias,
    matchCase: false,
    contextWords: [],
    brand,
    ...(await remarked(supabase, input.projectId, brands, brand, aliases)),
  };
}

// What the cards say -----------------------------------------------------------------------------------

/** What every change ends with: step 05 reads the past answers again, then step 06 their weeks. */
export const UPDATING = 'Past answers are being updated; the numbers follow.';

const prompts = (count: number) => (count === 1 ? '1 prompt' : `${count} prompts`);

/** The prompts a change of the client's names moved, and what that does; null when it moved none. */
export function movedWords({ branded, unbranded }: Remarked): string | null {
  const moved: string[] = [];
  if (branded > 0)
    moved.push(
      `${prompts(branded)} now ${branded === 1 ? 'names' : 'name'} the client and ${branded === 1 ? 'leaves' : 'leave'} the headline numbers`,
    );
  if (unbranded > 0)
    moved.push(
      `${prompts(unbranded)} no longer ${unbranded === 1 ? 'names' : 'name'} the client and ${unbranded === 1 ? 'joins' : 'join'} the headline numbers`,
    );
  return moved.length > 0
    ? `${moved.join('; ')}, from the next check. The headline series restart there, marked on the chart.`
    : null;
}

/** What a card says after a change. */
export function aliasNotice(result: NameChange): string {
  const { brand } = result;
  const whose = brand.role === 'client' && brand.parent_brand_id === null ? null : `${brand.name}’s names`;
  const rules = rulesWords(result);
  const head =
    result.change === 'removed'
      ? `Removed “${result.alias}”${whose ? ` from ${whose}` : ''}.`
      : result.change === 'added'
        ? `Added “${result.alias}”${whose ? ` to ${whose}` : ''}${rules ? `, counted only ${rules}` : ''}.`
        : `“${result.alias}” now counts ${rules ? `only ${rules}` : 'wherever an answer names it'}.`;
  if (brand.role !== 'client') return `${head} ${UPDATING}`;
  const moved = movedWords(result);
  return `${head} ${moved ?? 'No prompt changed. Past answers are matched again with the client’s names.'}`;
}
