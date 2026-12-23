import type { GlobalIgnoredNameRow, IgnoredKind } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { parseAlias } from '../workspaces/aliases';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { ADMIN_MESSAGES } from './ops';

/*
 * The global ignore list on /admin (step 11 section 4.4; F4-08, S11-10): the names that are no brand in
 * any project or audit. The founders read and change it with their own session, and row-level security
 * hides it from everyone else. A change files one recompute for every tracked project with answers,
 * which reads them again from what is stored, at no cost.
 */

export const GLOBAL_NAME_MESSAGES = {
  kind: 'Choose what the name is.',
  listed: 'That name is on the list already.',
  gone: 'That name is no longer on the list. The page now shows it as it stands.',
} as const;

export type GlobalName = Pick<GlobalIgnoredNameRow, 'id' | 'name'>;

export interface GlobalNameGroup {
  readonly kind: IgnoredKind;
  /** One of them, as the form offers it. */
  readonly one: string;
  /** All of them, over their names. */
  readonly many: string;
  readonly names: readonly GlobalName[];
}

const KINDS: readonly Omit<GlobalNameGroup, 'names'>[] = [
  {
    kind: 'publisher',
    one: 'Publisher, review site or community',
    many: 'Publishers, review sites and communities',
  },
  { kind: 'marketplace', one: 'Marketplace or shop', many: 'Marketplaces and shops' },
  { kind: 'generic', one: 'Generic word', many: 'Generic words' },
];

/** The Data API answers with at most this many rows at a time. */
const PAGE = 1000;

/** The whole list, by kind and then by name. */
export async function fetchGlobalNames(supabase: AppSupabase): Promise<GlobalNameGroup[]> {
  const rows: Pick<GlobalIgnoredNameRow, 'id' | 'name' | 'kind'>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('global_ignored_names')
      .select('id, name, kind')
      .order('name')
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`The global ignore list could not be read (${error.code ?? 'error'})`);
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return KINDS.map((group) => ({
    ...group,
    names: rows.filter((row) => row.kind === group.kind).map(({ id, name }) => ({ id, name })),
  }));
}

export type GlobalNameResult =
  { readonly ok: true; readonly name: string } | { readonly ok: false; readonly error: string };

const refused = (error: { readonly code?: string }): GlobalNameResult => ({
  ok: false,
  error: error.code === '42501' ? ADMIN_MESSAGES.notFounder : ADMIN_MESSAGES.failed,
});

export async function addGlobalName(
  supabase: AppSupabase,
  input: { name: unknown; kind: unknown },
): Promise<GlobalNameResult> {
  const name = parseAlias(input.name);
  if (!name) return { ok: false, error: WORKSPACE_MESSAGES.aliasText };
  const group = KINDS.find(({ kind }) => kind === input.kind);
  if (!group) return { ok: false, error: GLOBAL_NAME_MESSAGES.kind };
  const { error } = await supabase.from('global_ignored_names').insert({ name, kind: group.kind });
  if (error?.code === '23505') return { ok: false, error: GLOBAL_NAME_MESSAGES.listed };
  return error ? refused(error) : { ok: true, name };
}

export async function removeGlobalName(supabase: AppSupabase, id: unknown): Promise<GlobalNameResult> {
  if (!isUuid(id)) return { ok: false, error: ADMIN_MESSAGES.invalid };
  const { data, error } = await supabase
    .from('global_ignored_names')
    .delete()
    .eq('id', id.toLowerCase())
    .select('name');
  if (error) return refused(error);
  const removed = data[0];
  return removed ? { ok: true, name: removed.name } : { ok: false, error: GLOBAL_NAME_MESSAGES.gone };
}
