import type { IgnoredNameRow, IgnoredReason } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import {
  UPDATING,
  clientOf,
  fetchTrackedBrands,
  movedWords,
  ownerOf,
  parseAlias,
  saveName,
  type NameChange,
  type ProductAdded,
} from './aliases';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';

/*
 * The new-brand queue's decisions (step 11 section 4.4; F4-07, F4-08). Adding a name as a rival is
 * `rivals.ts`; merging it into a brand is an alias of it, or a product kept apart from it, in
 * `aliases.ts`; ignoring it is here. A decision has step 05 read the project's past answers again,
 * so it holds for them too.
 *
 * Ignoring has two meanings (S11-09). A name that is not a brand leaves every count: positions,
 * winners and shares of voice close up. A brand the agency does not want to track only leaves the
 * queue, because share of voice counts every brand an answer names (S06-04).
 */

export type IgnoredItem = Pick<IgnoredNameRow, 'id' | 'name' | 'reason'>;

const REASONS: readonly IgnoredReason[] = ['not_a_brand', 'not_tracked'];

/** The project's own ignore list; the global one is the founders' (S11-10). */
export async function fetchIgnoredNames(supabase: AppSupabase, projectId: string): Promise<IgnoredItem[]> {
  const { data, error } = await supabase
    .from('ignored_names')
    .select('id, name, reason')
    .eq('project_id', projectId)
    .order('name');
  if (error) throw new Error(`Could not read ignored names: ${error.message}`);
  return data;
}

/** Makes a name an alias of a brand, with no rules: it is a name of its own, not an everyday word. */
export function mergeName(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; brandId: unknown; name: unknown },
): Promise<Done<NameChange> | Failure> {
  if (!isUuid(input.brandId)) return Promise.resolve({ ok: false, error: WORKSPACE_MESSAGES.mergeBrand });
  return saveName(supabase, workspaceId, {
    projectId: input.projectId,
    brandId: input.brandId,
    alias: input.name,
    matchCase: false,
  });
}

export interface Ignored {
  readonly name: string;
  readonly reason: IgnoredReason;
  /** The project's client, whose queue it leaves. */
  readonly client: string;
}

export async function ignoreName(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; name: unknown; reason: unknown },
): Promise<Done<Ignored> | Failure> {
  if (!isUuid(input.projectId)) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  const name = parseAlias(input.name);
  if (!name) return { ok: false, error: WORKSPACE_MESSAGES.aliasText };
  const reason = REASONS.find((known) => known === input.reason);
  if (!reason) return { ok: false, error: WORKSPACE_MESSAGES.ignoreReason };
  const brands = await fetchTrackedBrands(supabase, workspaceId, input.projectId);
  const client = clientOf(brands);
  if (!client) return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  // A tracked brand's names are never ignored, so the entry would do nothing.
  const owner = ownerOf(brands, name);
  if (owner) return { ok: false, error: `“${name}” counts as ${owner.name}, so it cannot be ignored.` };

  const { error } = await supabase
    .from('ignored_names')
    .insert({ workspace_id: workspaceId, project_id: input.projectId, name, reason });
  if (error?.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.ignoredAlready };
  if (error) return refused(error, 'Ignoring a name');
  return { ok: true, name, reason, client: client.name };
}

/** Takes a name off the project's ignore list, so it can be queued again. */
export async function restoreName(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; ignoredId: unknown },
): Promise<Done<{ name: string }> | Failure> {
  if (!isUuid(input.projectId) || !isUuid(input.ignoredId))
    return { ok: false, error: WORKSPACE_MESSAGES.ignoredNotFound };
  const { data, error } = await supabase
    .from('ignored_names')
    .delete()
    .eq('id', input.ignoredId)
    .eq('project_id', input.projectId)
    .eq('workspace_id', workspaceId)
    .select('name');
  if (error) return refused(error, 'Putting a name back');
  const restored = data[0];
  if (!restored) return { ok: false, error: WORKSPACE_MESSAGES.ignoredNotFound };
  return { ok: true, name: restored.name };
}

// What the card says --------------------------------------------------------------------------------

export function mergedNotice(result: NameChange): string {
  const moved = movedWords(result);
  return `“${result.alias}” merged into ${result.brand.name}. ${moved ? `${moved} ` : ''}${UPDATING}`;
}

export function productNotice(result: ProductAdded): string {
  const moved = movedWords(result);
  return `${result.name} is kept apart as a product of ${result.parent.name}. ${moved ? `${moved} ` : ''}${UPDATING}`;
}

export const ignoredNotice = ({ name, reason, client }: Ignored): string =>
  reason === 'not_a_brand'
    ? `${name} ignored for ${client}. It won’t be queued again, and no answer counts it as a brand. ${UPDATING}`
    : `${name} ignored for ${client}. It won’t be queued again; share of voice still counts it.`;

export const restoredNotice = (name: string): string =>
  `${name} is off the ignore list, and queued again once enough answers name it. ${UPDATING}`;
