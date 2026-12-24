import { FACT_FIELDS, FACT_FIELD_LABELS, type FactField } from '@cq/core';
import { text } from '../auth/input';
import { formatDay } from '../format';
import type { FactRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';
import { SETUP_LIMITS, SINGLE_LINE } from './setup';
import { displayUrl } from './wizard';

/*
 * A project's facts sheet after setup (step 14; F7-04): what wrong-fact alerts hold answers against. A
 * line somebody writes is theirs and confirmed as they save it, so it no longer names the page it was
 * read from. The database closes the alerts about a line that is changed or removed, and has the past
 * answers held against the new sheet (step 05).
 */

/** The longest a line may be; the database holds to the same. */
export const FACT_LENGTH = 500;

export type Fact = Pick<FactRow, 'id' | 'field' | 'value' | 'source' | 'source_url' | 'confirmed_at'>;

/** The sheet, by kind of fact and in the order it was written. */
export async function fetchFacts(
  supabase: AppSupabase,
  workspaceId: string,
  projectId: string,
): Promise<Fact[]> {
  const { data, error } = await supabase
    .from('facts')
    .select('id, field, value, source, source_url, confirmed_at')
    .eq('workspace_id', workspaceId)
    .eq('project_id', projectId)
    .order('field')
    .order('created_at')
    .order('id');
  if (error) throw new Error(`Could not read the facts sheet: ${error.message}`);
  return data;
}

/** A line as Project setup shows it. */
export interface FactItem {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  /** "From corvana.com/pricing, confirmed 18 Sep". */
  readonly source: string;
  /** Read from the site and confirmed by nobody: no answer is held against it until then. */
  readonly unconfirmed: boolean;
}

export function factItem(fact: Fact, now: Date): FactItem {
  const from =
    fact.source === 'user'
      ? 'Written by your team'
      : `From ${fact.source_url ? displayUrl(fact.source_url) : 'the website'}`;
  const unconfirmed = fact.source === 'website' && fact.confirmed_at === null;
  return {
    id: fact.id,
    label: FACT_FIELD_LABELS[fact.field],
    value: fact.value,
    source: unconfirmed
      ? `${from}. Not confirmed, so no answer is held against it yet`
      : `${from}${fact.confirmed_at ? `, confirmed ${formatDay(fact.confirmed_at, now)}` : ''}`,
    unconfirmed,
  };
}

const fail = (error: string): Failure => ({ ok: false, error });

const sameValue = (a: string, b: string): boolean => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

/** What a change says once it is made. Alerts that rested on an old line close with it (section 4.7). */
export type FactChange = Done<{ readonly field: FactField; readonly value: string }>;

export const factAddedNotice = ({ field }: { readonly field: FactField }): string =>
  `${FACT_FIELD_LABELS[field]} added. Answers are held against it from now on.`;
export const FACT_CHANGED_NOTICE = 'Facts sheet updated. Alerts on this fact close.';
export const FACT_REMOVED_NOTICE = 'Fact removed. Alerts on it close.';

/** Writes a new line. */
export async function addFact(
  supabase: AppSupabase,
  workspaceId: string,
  input: { readonly projectId: unknown; readonly field: unknown; readonly value: unknown },
): Promise<FactChange | Failure> {
  if (!isUuid(input.projectId)) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const field = FACT_FIELDS.find((known) => known === input.field);
  if (!field) return fail(WORKSPACE_MESSAGES.factField);
  const value = SINGLE_LINE(text(input.value), FACT_LENGTH);
  if (!value) return fail(WORKSPACE_MESSAGES.factText);
  const { data: project, error } = await supabase
    .from('projects')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('id', input.projectId)
    .neq('status', 'archived')
    .maybeSingle();
  if (error) return refused(error, 'Reading a project');
  if (!project) return fail(WORKSPACE_MESSAGES.projectNotFound);
  const sheet = await fetchFacts(supabase, workspaceId, project.id);
  if (sheet.some((fact) => fact.field === field && sameValue(fact.value, value)))
    return fail(WORKSPACE_MESSAGES.factTaken);
  if (sheet.length >= SETUP_LIMITS.facts) return fail(WORKSPACE_MESSAGES.factsFull);
  const { error: refusal } = await supabase.from('facts').insert({
    workspace_id: workspaceId,
    project_id: project.id,
    field,
    value,
    source: 'user',
    confirmed_at: new Date().toISOString(),
  });
  if (refusal) return refused(refusal, 'Adding a fact');
  return { ok: true, field, value };
}

/** Changes what a line says, or confirms it as it is. */
export async function saveFact(
  supabase: AppSupabase,
  workspaceId: string,
  input: { readonly factId: unknown; readonly value: unknown },
): Promise<FactChange | Failure> {
  if (!isUuid(input.factId)) return fail(WORKSPACE_MESSAGES.factGone);
  const value = SINGLE_LINE(text(input.value), FACT_LENGTH);
  if (!value) return fail(WORKSPACE_MESSAGES.factText);
  const { data, error } = await supabase
    .from('facts')
    .update({ value, source: 'user', source_url: null, confirmed_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId)
    .eq('id', input.factId)
    .select('field, value');
  if (error) return refused(error, 'Changing a fact');
  const [fact] = data;
  return fact ? { ok: true, ...fact } : fail(WORKSPACE_MESSAGES.factGone);
}

export async function removeFact(
  supabase: AppSupabase,
  workspaceId: string,
  factId: unknown,
): Promise<FactChange | Failure> {
  if (!isUuid(factId)) return fail(WORKSPACE_MESSAGES.factGone);
  const { data, error } = await supabase
    .from('facts')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('id', factId)
    .select('field, value');
  if (error) return refused(error, 'Removing a fact');
  const [fact] = data;
  return fact ? { ok: true, ...fact } : fail(WORKSPACE_MESSAGES.factGone);
}
