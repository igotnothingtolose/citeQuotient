import { editedQuestion, questionsProblem, problemWords, type AuditQuestion } from '@cq/audit/questions';
import {
  AUDIT_MAX_QUESTIONS,
  AUDIT_MAX_RIVALS,
  LANGUAGES,
  MARKETS,
  limitOfHint,
  type AliasRule,
  type Language,
  type LimitKind,
  type Market,
} from '@cq/core';
import { PROMPT_INTENTS, type PromptIntent } from '@cq/onboarding/prompts';
import { text } from '../auth/input';
import type { AuditIntakePayload, AuditStarted } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type DbError, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';
import { fetchClientAliases } from '../workspaces/projects';
import { SETUP_LIMITS, SINGLE_LINE, list, oneOf, record, uuids } from '../workspaces/setup';

/*
 * What the audit screens do (step 10 sections 4.1, 4.5 and 4.6; F1-01, F1-02, F1-13, F1-18). Each
 * runs with the signed-in person's own session through the database's functions, which decide who may
 * do it, what the plan has left and whether today's earlier audit answers it. Server Actions are
 * public endpoints, so what the browser sends is checked here first.
 */

/** A new audit as its first step sends it. */
export interface AuditDraftInput {
  /** The accepted checks of the prospect's domains; the first is the one the audit is named after. */
  readonly domains: readonly string[];
  readonly brandName: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  /** Up to five; left empty, the rivals are found in the answers (F1-17). */
  readonly rivals: readonly string[];
  /** Run the questions as drafted (F1-02's default), or wait for them to be edited. */
  readonly atOnce: boolean;
}

/** A started audit, or the one from today that answers it; at a plan's limit, which one (F8-08). */
export type AuditResult =
  Done<{ auditId: string; reused: boolean }> | (Failure & { readonly limit?: LimitKind });

/** The intake as create_audit takes it; null when anything is missing, too long or not a choice. */
export function readAuditDraft(value: unknown): AuditIntakePayload | null {
  const draft = record(value);
  if (!draft) return null;
  const domains = uuids(draft.domains, SETUP_LIMITS.domains);
  const brandName = SINGLE_LINE(text(draft.brandName), 120);
  const category = SINGLE_LINE(text(draft.category), 120);
  const market = oneOf(MARKETS, draft.market);
  const language = oneOf(LANGUAGES, draft.language);
  const rivals = list(draft.rivals ?? [], AUDIT_MAX_RIVALS);
  if (!domains || !brandName || !category || !market || !language || !rivals) return null;
  if (typeof draft.atOnce !== 'boolean') return null;
  const names: string[] = [];
  for (const rival of rivals) {
    const typed = text(rival);
    if (typed.trim() === '') continue;
    const name = SINGLE_LINE(typed, 120);
    if (!name) return null;
    names.push(name);
  }
  return {
    domains: [...new Set(domains)].map((id) => ({ request_id: id })),
    brand_name: brandName,
    category,
    market,
    language,
    rivals: names,
    run_at_once: draft.atOnce,
  };
}

const started = (data: AuditStarted | null, error: DbError | null, what: string): AuditResult => {
  if (error || !data) {
    const failure = refused(error ?? {}, what);
    const limit = limitOfHint(error?.hint);
    return limit ? { ...failure, limit } : failure;
  }
  return { ok: true, auditId: data.audit_id, reused: data.reused };
};

/** Starts an audit: at once, or drafting its questions for the person to edit. */
export async function createAudit(
  supabase: AppSupabase,
  workspaceId: string,
  draft: unknown,
): Promise<AuditResult> {
  if (!isUuid(workspaceId)) return { ok: false, error: WORKSPACE_MESSAGES.unavailable };
  const intake = readAuditDraft(draft);
  if (!intake) return { ok: false, error: WORKSPACE_MESSAGES.auditInvalid };
  const { data, error } = await supabase.rpc('create_audit', {
    p_workspace_id: workspaceId,
    p_intake: intake,
  });
  return started(data, error, 'Starting an audit');
}

/** The edited questions, each marked branded by the prospect's names as we know them (F1-12). */
export function readAuditQuestions(
  value: unknown,
  brand: string,
  names: readonly AliasRule[],
): AuditQuestion[] | null {
  const items = list(value, AUDIT_MAX_QUESTIONS);
  if (!items) return null;
  const out: AuditQuestion[] = [];
  for (const item of items) {
    const row = record(item);
    const intent: PromptIntent | null = row ? oneOf(PROMPT_INTENTS, row.intent) : null;
    const typed = row ? text(row.text) : '';
    if (!intent || typed.length > 2000) return null;
    out.push(editedQuestion({ text: typed.replace(/\p{Cc}+/gu, ' '), intent }, brand, names));
  }
  return out;
}

/** "Run audit": the questions as the person left them. */
export async function runAudit(
  supabase: AppSupabase,
  workspaceId: string,
  auditId: string,
  questions: unknown,
): Promise<AuditResult> {
  if (!isUuid(workspaceId) || !isUuid(auditId)) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const { data: audit, error } = await supabase
    .from('audits')
    .select('id, project_id, brand_name')
    .eq('workspace_id', workspaceId)
    .eq('id', auditId)
    .maybeSingle();
  if (error) return refused(error, 'Reading an audit');
  if (!audit) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const names = await fetchClientAliases(supabase, audit.project_id);
  const edited = readAuditQuestions(questions, audit.brand_name, names);
  if (!edited) return { ok: false, error: WORKSPACE_MESSAGES.auditQuestions };
  const problem = questionsProblem(edited);
  if (problem) return { ok: false, error: problemWords(problem) };
  const result = await supabase.rpc('run_audit', { p_audit_id: audit.id, p_questions: edited });
  return started(result.data, result.error, 'Running an audit');
}

/** Ninety more days for the link, from today when it has run out (F1-13). */
export async function extendLink(
  supabase: AppSupabase,
  auditId: string,
): Promise<Done<{ until: string }> | Failure> {
  if (!isUuid(auditId)) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const { data, error } = await supabase.rpc('extend_audit_link', { p_audit_id: auditId });
  if (error || !data) return refused(error ?? {}, 'Extending a report’s link');
  return { ok: true, until: data };
}

/** Prints the report's PDF again. It is printed from the public page, so its link must be live. */
export async function printAgain(supabase: AppSupabase, auditId: string): Promise<Done | Failure> {
  if (!isUuid(auditId)) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const { error } = await supabase.rpc('request_audit_pdf', { p_audit_id: auditId });
  return error ? refused(error, 'Asking for a report’s PDF') : { ok: true };
}

/** Notes the client project made from an audit ("Start tracking this brand"). */
export async function trackAudit(
  supabase: AppSupabase,
  auditId: string,
  projectId: string,
): Promise<Done | Failure> {
  if (!isUuid(auditId) || !isUuid(projectId)) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const { error } = await supabase.rpc('track_audit', { p_audit_id: auditId, p_project_id: projectId });
  return error ? refused(error, 'Tying an audit to its project') : { ok: true };
}

/** Deletes an audit with its report, link, PDF and answers (section 4.6). */
export async function deleteAudit(supabase: AppSupabase, auditId: string): Promise<Done | Failure> {
  if (!isUuid(auditId)) return { ok: false, error: WORKSPACE_MESSAGES.auditNotFound };
  const { error } = await supabase.rpc('delete_audit', { p_audit_id: auditId });
  return error ? refused(error, 'Deleting an audit') : { ok: true };
}
