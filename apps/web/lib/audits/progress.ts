import { auditStages, elapsedWords, failureWords, type Stage } from '@cq/audit';
import { ENGINES, ENGINE_LABELS, auditLinkPath, type AuditState } from '@cq/core';
import type { AuditProgressRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { isUuid } from '../workspaces/ids';
import { fetchPlanUsage } from '../workspaces/plans';

/*
 * An audit while it runs (step 10 section 4.1; F1-08, F1-19): the stages with their times, and how
 * far each engine's answers are. The running page asks for it every few seconds.
 */

/** One engine's answers, as the running page counts them. */
export interface EngineProgress {
  readonly engine: string;
  readonly label: string;
  readonly answered: number;
  readonly requested: number;
  /** Asked again in Live mode (F1-08). */
  readonly live: number;
  /** Searches whose results page showed no AI Overview: an answer, not a gap (SP-35). */
  readonly noOverview: number;
  /** Not coming any more: the audit closed without them. */
  readonly missing: number;
}

export interface ProgressView {
  readonly state: AuditState;
  /** Seconds since the audit was run, or how long it took; null before that. */
  readonly seconds: number | null;
  readonly questions: number;
  readonly stages: readonly Stage[];
  readonly engines: readonly EngineProgress[];
  readonly answered: number;
  readonly requested: number;
  /** "7m 42s" once the report is out. */
  readonly took: string | null;
  /** Why it stopped, in words. */
  readonly failure: string | null;
  /** The report's public address, once there is one. */
  readonly link: string | null;
}

export function progressView(
  row: AuditProgressRow,
  options: { readonly whiteLabel: boolean; readonly token?: string | null },
): ProgressView {
  const sum = (key: 'requested' | 'answered' | 'extracted') =>
    row.engines.reduce((total, engine) => total + engine[key], 0);
  const until = row.published_at ?? row.now;
  const seconds =
    row.started_at === null
      ? null
      : Math.max(0, Math.round((Date.parse(until) - Date.parse(row.started_at)) / 1000));
  const closed = row.state === 'scoring' || row.state === 'published';
  return {
    state: row.state,
    seconds,
    questions: row.questions,
    stages: auditStages({
      state: row.state,
      questions: row.questions,
      requested: sum('requested'),
      answered: sum('answered'),
      extracted: sum('extracted'),
      times: row.timing,
      seconds: seconds ?? 0,
      whiteLabel: options.whiteLabel,
    }),
    engines: ENGINES.map((engine) => {
      const counted = row.engines.find((candidate) => candidate.engine === engine);
      const requested = counted?.requested ?? 0;
      const answered = counted?.answered ?? 0;
      return {
        engine,
        label: ENGINE_LABELS[engine],
        requested,
        answered,
        live: counted?.live ?? 0,
        noOverview: counted?.no_overview ?? 0,
        missing: closed ? requested - answered : 0,
      };
    }),
    answered: sum('answered'),
    requested: sum('requested'),
    took: row.state === 'published' && seconds !== null ? elapsedWords(seconds) : null,
    failure: row.state === 'failed' ? failureWords(row.failure) : null,
    link: options.token ? auditLinkPath(options.token) : null,
  };
}

export async function fetchProgress(
  supabase: AppSupabase,
  auditId: string,
): Promise<AuditProgressRow | null> {
  const { data, error } = await supabase.rpc('audit_progress', { p_audit_id: auditId });
  if (error) throw new Error(`Could not read an audit's progress: ${error.message}`);
  return data;
}

/** GET /api/workspaces/:id/audits/:auditId/progress, for the workspace's own people. */
export async function progressResponse(
  caller: Caller,
  workspaceId: string,
  auditId: string,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, () => true);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(auditId)) return json(404, { error: 'not_found' });
  const { data: audit, error } = await caller.supabase
    .from('audits')
    .select('id, link_token')
    .eq('workspace_id', workspace.id)
    .eq('id', auditId)
    .maybeSingle();
  if (error) {
    console.error('Reading an audit failed:', error.message);
    return json(500, { error: 'unavailable' });
  }
  if (!audit) return json(404, { error: 'not_found' });
  try {
    const [row, usage] = await Promise.all([
      fetchProgress(caller.supabase, audit.id),
      fetchPlanUsage(caller.supabase, workspace.id),
    ]);
    if (!row) return json(404, { error: 'not_found' });
    return json(200, progressView(row, { whiteLabel: usage.whiteLabel, token: audit.link_token }));
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : 'Reading an audit’s progress failed');
    return json(500, { error: 'unavailable' });
  }
}
