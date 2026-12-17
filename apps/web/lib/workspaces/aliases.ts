import { aliasScript, isBrandedPrompt, type AliasRule } from '@cq/core';
import { MAX_ALIAS_LENGTH } from '@cq/onboarding';
import { text } from '../auth/input';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';

/*
 * The client's names after setup (step 08 section 4.2; F2-03): the Aliases card of Project setup
 * adds and removes aliases, and every change marks the project's prompts branded or not again by
 * the same rule as the prompt editor. A prompt that moves leaves or joins the headline numbers at
 * its next check, where the chart marks the restart (decision S08-03). The scheduler applies the
 * rule again before each check, so a change made any other way is caught too. Changing an alias
 * also has step 05 match the project's past answers again.
 */

export interface ClientAlias {
  readonly id: string;
  readonly alias: string;
  readonly match_case: boolean;
  readonly script: 'latin' | 'devanagari';
}

export interface ClientNames {
  readonly brandId: string;
  readonly workspaceId: string;
  /** The client brand's own name, which always counts. */
  readonly name: string;
  readonly aliases: readonly ClientAlias[];
}

/** The client brand of a project and its aliases; null when the project has none yet. */
export async function fetchClientNames(
  supabase: AppSupabase,
  projectId: string,
): Promise<ClientNames | null> {
  const { data: brand, error } = await supabase
    .from('brands')
    .select('id, workspace_id, name')
    .eq('project_id', projectId)
    .eq('role', 'client')
    .is('parent_brand_id', null)
    .order('created_at')
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the client brand: ${error.message}`);
  if (!brand) return null;
  const { data: aliases, error: aliasError } = await supabase
    .from('brand_aliases')
    .select('id, alias, match_case, script')
    .eq('brand_id', brand.id)
    .order('created_at')
    .order('alias');
  if (aliasError) throw new Error(`Could not read aliases: ${aliasError.message}`);
  return { brandId: brand.id, workspaceId: brand.workspace_id, name: brand.name, aliases };
}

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

const rulesOf = (names: ClientNames): AliasRule[] => [
  { alias: names.name },
  ...names.aliases.map((alias) => ({ alias: alias.alias, matchCase: alias.match_case })),
];

/** An alias as typed: one line, 1 to 120 characters, spaces tidied. */
export function parseAlias(value: unknown): string | null {
  const alias = text(value).trim().replace(/\s+/g, ' ').normalize('NFC');
  return alias.length >= 1 && alias.length <= MAX_ALIAS_LENGTH && !/\p{Cc}/u.test(alias) ? alias : null;
}

export async function addClientAlias(
  supabase: AppSupabase,
  input: { projectId: unknown; alias: unknown; matchCase: unknown },
): Promise<Done<{ alias: string } & Remarked> | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const alias = parseAlias(input.alias);
  if (!alias) return { ok: false, error: WORKSPACE_MESSAGES.aliasText };
  const names = await fetchClientNames(supabase, input.projectId);
  if (!names) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const taken = [names.name, ...names.aliases.map((row) => row.alias)].some(
    (known) => known.toLocaleLowerCase() === alias.toLocaleLowerCase(),
  );
  if (taken) return { ok: false, error: WORKSPACE_MESSAGES.aliasTaken };
  const matchCase = input.matchCase === 'on' || input.matchCase === true;
  const { data: row, error } = await supabase
    .from('brand_aliases')
    .insert({
      workspace_id: names.workspaceId,
      brand_id: names.brandId,
      alias,
      script: aliasScript(alias),
      match_case: matchCase,
    })
    .select('id, alias, match_case, script')
    .single();
  if (error) {
    if (error.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.aliasTaken };
    return refused(error, 'Adding an alias');
  }
  const remarked = await remarkProjectPrompts(
    supabase,
    input.projectId,
    rulesOf({ ...names, aliases: [...names.aliases, row] }),
  );
  return { ok: true, alias, ...remarked };
}

export async function removeClientAlias(
  supabase: AppSupabase,
  input: { projectId: unknown; aliasId: unknown },
): Promise<Done<{ alias: string } & Remarked> | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  if (!isUuid(input.aliasId)) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const names = await fetchClientNames(supabase, input.projectId);
  if (!names) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const target = names.aliases.find((row) => row.id === input.aliasId);
  if (!target) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const { data: removed, error } = await supabase
    .from('brand_aliases')
    .delete()
    .eq('id', target.id)
    .eq('brand_id', names.brandId)
    .select('id');
  if (error) return refused(error, 'Removing an alias');
  if (removed.length === 0) return { ok: false, error: WORKSPACE_MESSAGES.aliasNotFound };
  const remarked = await remarkProjectPrompts(
    supabase,
    input.projectId,
    rulesOf({ ...names, aliases: names.aliases.filter((row) => row.id !== target.id) }),
  );
  return { ok: true, alias: target.alias, ...remarked };
}

const prompts = (count: number) => (count === 1 ? '1 prompt' : `${count} prompts`);

/** What the Aliases card says after a change. */
export function aliasNotice(change: 'added' | 'removed', result: { alias: string } & Remarked): string {
  const moved: string[] = [];
  if (result.branded > 0)
    moved.push(
      `${prompts(result.branded)} now ${result.branded === 1 ? 'names' : 'name'} the client and ${result.branded === 1 ? 'leaves' : 'leave'} the headline numbers`,
    );
  if (result.unbranded > 0)
    moved.push(
      `${prompts(result.unbranded)} no longer ${result.unbranded === 1 ? 'names' : 'name'} the client and ${result.unbranded === 1 ? 'joins' : 'join'} the headline numbers`,
    );
  const head = `${change === 'added' ? 'Added' : 'Removed'} “${result.alias}”.`;
  if (moved.length === 0)
    return `${head} No prompt changed. Past answers are matched again with the client’s names.`;
  return `${head} ${moved.join('; ')}, from the next check. The headline series restart there, marked on the chart.`;
}
