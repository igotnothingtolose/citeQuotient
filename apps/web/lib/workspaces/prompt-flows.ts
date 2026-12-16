import { LANGUAGES, MARKETS, isBrandedPrompt, type Language, type Market } from '@cq/core';
import type { PromptIntent, PromptSchedule, PromptStatus } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { INTENTS } from '../tracking/filters';
import { parsePromptText, refused, type Done, type Failure } from './flows';
import { isUuid } from './ids';
import { WORKSPACE_MESSAGES } from './messages';
import { fetchClientAliases } from './projects';

/*
 * The prompt screen's changes (step 08 section 4.3, F2-02): adding a prompt, pausing and resuming
 * prompts, and a prompt's intent and schedule. Each runs with the person's own session: row-level
 * security keeps them to their workspace (SP-05), and the plan's limits are the database's (S07-02):
 * a prompt brought back or moved to the daily schedule counts like a new one. Whether a prompt is
 * branded is worked out here from the client's names (F2-03), never taken from the form.
 */

export const SCHEDULES: readonly PromptSchedule[] = ['weekly', 'daily'];
export const STATUSES: readonly PromptStatus[] = ['active', 'paused'];

/** Prompts one bulk change may name: a page of the prompt table. */
export const MAX_PROMPTS_AT_ONCE = 500;

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;

export const PROMPT_MESSAGES = {
  fields: 'Choose the prompt’s intent, language, country and schedule.',
  duplicate: 'This project already tracks that prompt in that language and country.',
  projectNotFound: 'That project is not in this workspace.',
  noneChosen: 'Choose at least one prompt.',
} as const;

export interface NewPrompt {
  readonly projectId: string;
  readonly text: string;
  readonly intent: PromptIntent;
  readonly language: Language;
  readonly country: Market;
  readonly schedule: PromptSchedule;
}

export function parseNewPrompt(input: {
  projectId: unknown;
  text: unknown;
  intent: unknown;
  language: unknown;
  country: unknown;
  schedule: unknown;
}): NewPrompt | Failure {
  if (!isUuid(input.projectId)) return { ok: false, error: PROMPT_MESSAGES.projectNotFound };
  const text = parsePromptText(input.text);
  if (!text) return { ok: false, error: WORKSPACE_MESSAGES.promptText };
  const intent = oneOf(INTENTS, input.intent);
  const language = oneOf(LANGUAGES, input.language);
  const country = oneOf(MARKETS, input.country);
  const schedule = oneOf(SCHEDULES, input.schedule ?? 'weekly');
  if (!intent || !language || !country || !schedule) return { ok: false, error: PROMPT_MESSAGES.fields };
  return { projectId: input.projectId.toLowerCase(), text, intent, language, country, schedule };
}

const sameText = (a: string, b: string) => a.toLocaleLowerCase('en-IN') === b.toLocaleLowerCase('en-IN');

/** Adds a prompt to a project, weekly unless it asks for daily (F2-02, F2-19). */
export async function addPrompt(
  supabase: AppSupabase,
  workspaceId: string,
  input: Parameters<typeof parseNewPrompt>[0],
): Promise<Done<{ readonly branded: boolean; readonly projectId: string }> | Failure> {
  const prompt = parseNewPrompt(input);
  if ('ok' in prompt) return prompt;
  const { data: project, error } = await supabase
    .from('projects')
    .select('id, status')
    .eq('workspace_id', workspaceId)
    .eq('id', prompt.projectId)
    .neq('status', 'archived')
    .maybeSingle();
  if (error) return refused(error, 'Reading a project');
  if (!project) return { ok: false, error: PROMPT_MESSAGES.projectNotFound };
  const { data: current, error: readError } = await supabase
    .from('prompts')
    .select('text, language, country')
    .eq('project_id', prompt.projectId)
    .is('superseded_at', null);
  if (readError) return refused(readError, 'Reading prompts');
  if (
    current.some(
      (row) =>
        sameText(row.text, prompt.text) && row.language === prompt.language && row.country === prompt.country,
    )
  )
    return { ok: false, error: PROMPT_MESSAGES.duplicate };
  const branded = isBrandedPrompt(prompt.text, await fetchClientAliases(supabase, prompt.projectId));
  const { error: insertError } = await supabase.from('prompts').insert({
    workspace_id: workspaceId,
    project_id: prompt.projectId,
    text: prompt.text,
    intent: prompt.intent,
    language: prompt.language,
    country: prompt.country,
    schedule: prompt.schedule,
    status: 'active',
    is_branded: branded,
  });
  if (insertError) return refused(insertError, 'Adding a prompt');
  return { ok: true, branded, projectId: prompt.projectId };
}

/**
 * Pauses or resumes prompts (current versions only). History is kept either way; a paused prompt
 * stops counting from its next check, and resuming counts against the plan's prompts.
 */
export async function setPromptStatus(
  supabase: AppSupabase,
  workspaceId: string,
  input: { promptIds: readonly unknown[]; status: unknown },
): Promise<Done<{ readonly changed: number }> | Failure> {
  const status = oneOf(STATUSES, input.status);
  const ids = [...new Set(input.promptIds.filter(isUuid).map((id) => id.toLowerCase()))];
  if (!status || ids.length === 0 || ids.length > MAX_PROMPTS_AT_ONCE)
    return { ok: false, error: PROMPT_MESSAGES.noneChosen };
  const { data, error } = await supabase
    .from('prompts')
    .update({ status })
    .eq('workspace_id', workspaceId)
    .in('id', ids)
    .is('superseded_at', null)
    .neq('status', status)
    .select('id');
  if (error) return refused(error, 'Pausing or resuming prompts');
  return { ok: true, changed: data.length };
}

/** A prompt's intent and schedule, changed in place: neither changes what is asked. */
export async function savePromptSettings(
  supabase: AppSupabase,
  workspaceId: string,
  input: { promptId: unknown; intent: unknown; schedule: unknown },
): Promise<Done<{ readonly changed: boolean }> | Failure> {
  if (!isUuid(input.promptId)) return { ok: false, error: WORKSPACE_MESSAGES.promptNotFound };
  const intent = oneOf(INTENTS, input.intent);
  const schedule = oneOf(SCHEDULES, input.schedule);
  if (!intent || !schedule) return { ok: false, error: PROMPT_MESSAGES.fields };
  const { data: row, error } = await supabase
    .from('prompts')
    .select('id, intent, schedule, superseded_at')
    .eq('workspace_id', workspaceId)
    .eq('id', input.promptId.toLowerCase())
    .maybeSingle();
  if (error) return refused(error, 'Reading a prompt');
  if (!row) return { ok: false, error: WORKSPACE_MESSAGES.promptNotFound };
  if (row.superseded_at !== null) return { ok: false, error: WORKSPACE_MESSAGES.promptSuperseded };
  if (row.intent === intent && row.schedule === schedule) return { ok: true, changed: false };
  const { error: updateError } = await supabase
    .from('prompts')
    .update({ intent, schedule })
    .eq('id', row.id)
    .is('superseded_at', null);
  if (updateError) return refused(updateError, 'Saving a prompt');
  return { ok: true, changed: true };
}
