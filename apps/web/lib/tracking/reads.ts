import {
  metricRowOf,
  storedCellOf,
  type Engine,
  type MetricName,
  type MetricRow,
  type StoredCell,
} from '@cq/core';
import type { CheckRow, RivalChangeRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { addWeeks } from './filters';

/*
 * What the tracking screens read, with the signed-in person's session (SP-05): the metric layer's
 * stored rows, as `metricRowOf` turns them back into its own rows, so a screen shows exactly what
 * the metrics job computed and computes nothing itself (SP-34); the project's brands; and the
 * checks behind a week.
 */

/** Rows per request: the Data API returns at most 1,000. */
const PAGE = 1000;

export interface ProjectBrand {
  readonly id: string;
  readonly name: string;
  readonly role: 'client' | 'rival';
}

/** The project's brands (sub-brands count as brands of their own in the metrics, so they are left out). */
export async function fetchProjectBrands(supabase: AppSupabase, projectId: string): Promise<ProjectBrand[]> {
  const { data, error } = await supabase
    .from('brands')
    .select('id, name, role')
    .eq('project_id', projectId)
    .is('parent_brand_id', null)
    .order('role')
    .order('name');
  if (error) throw new Error(`Could not read brands: ${error.message}`);
  return data;
}

/** Each rival's websites; a rival added from the new-brand queue may have none yet (S11-11). */
export async function fetchRivalSites(
  supabase: AppSupabase,
  rivalIds: readonly string[],
): Promise<Map<string, string[]>> {
  const sites = new Map<string, string[]>();
  if (rivalIds.length === 0) return sites;
  const { data, error } = await supabase
    .from('rival_domains')
    .select('brand_id, domain')
    .in('brand_id', [...rivalIds])
    .order('domain');
  if (error) throw new Error(`Could not read rival websites: ${error.message}`);
  for (const { brand_id, domain } of data)
    if (!sites.get(brand_id)?.includes(domain)) sites.set(brand_id, [...(sites.get(brand_id) ?? []), domain]);
  return sites;
}

/** The days the project's rivals changed, newest first (F4-09, S11-12). */
export async function fetchRivalChanges(supabase: AppSupabase, projectId: string): Promise<RivalChangeRow[]> {
  const { data, error } = await supabase
    .from('rival_changes')
    .select('*')
    .eq('project_id', projectId)
    .order('changed_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(50);
  if (error) throw new Error(`Could not read rival changes: ${error.message}`);
  return data;
}

/**
 * Whether the project's numbers are being brought up to date: its past answers are being read again
 * after a change of its brands, names or labels (step 05), or a week of them is being computed (step 06).
 */
export async function fetchUpdating(supabase: AppSupabase, projectId: string): Promise<boolean> {
  const [answers, weeks] = await Promise.all([
    supabase
      .from('extraction_recomputes')
      .select('id')
      .eq('project_id', projectId)
      .is('finished_at', null)
      .limit(1),
    supabase
      .from('metric_requests')
      .select('id')
      .eq('project_id', projectId)
      .is('finished_at', null)
      .limit(1),
  ]);
  if (answers.error) throw new Error(`Could not read recomputes: ${answers.error.message}`);
  if (weeks.error) throw new Error(`Could not read metric requests: ${weeks.error.message}`);
  return answers.data.length > 0 || weeks.data.length > 0;
}

/** Each project's client brand in a workspace, for the all-clients screen (F2-16). */
export async function fetchClientBrands(
  supabase: AppSupabase,
  workspaceId: string,
): Promise<Map<string, ProjectBrand>> {
  const { data, error } = await supabase
    .from('brands')
    .select('id, name, role, project_id')
    .eq('workspace_id', workspaceId)
    .eq('role', 'client')
    .is('parent_brand_id', null);
  if (error) throw new Error(`Could not read brands: ${error.message}`);
  return new Map(data.map(({ project_id, ...brand }) => [project_id, brand]));
}

/** Which rows to read. `undefined` leaves a column unfiltered; null asks for null. */
export interface RowQuery {
  readonly weeks: readonly string[];
  readonly metrics: readonly MetricName[];
  readonly grain?: 'week' | 'prompt';
  readonly engine?: Engine | null;
  /** Rows of every engine, the overall row left out. */
  readonly engines?: true;
  readonly intent?: string | null;
  /** Rows of every intent, the rows without one left out. */
  readonly intents?: true;
  readonly language?: string | null;
  readonly languages?: true;
  readonly branded?: boolean;
  /** 'none' (the default): rows without a model label; 'split': only an engine's rows per label. */
  readonly modelLabel?: 'none' | 'split' | 'any';
  /** A brand's rows, the rows about the answers themselves (null), or both (`brandOrNone`). */
  readonly brand?: string | null;
  readonly brandOrNone?: string;
  readonly prompt?: string;
  readonly check?: string;
}

export async function fetchRows(supabase: AppSupabase, projectId: string, q: RowQuery): Promise<MetricRow[]> {
  if (q.weeks.length === 0 || q.metrics.length === 0) return [];
  const rows: MetricRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = supabase
      .from('metric_values')
      .select('*')
      .eq('project_id', projectId)
      .in('week', [...q.weeks])
      .in('metric', [...q.metrics])
      .eq('grain', q.grain ?? 'week');
    if (q.engine !== undefined)
      query = q.engine === null ? query.is('engine', null) : query.eq('engine', q.engine);
    if (q.engines) query = query.not('engine', 'is', null);
    if (q.intent !== undefined)
      query = q.intent === null ? query.is('intent', null) : query.eq('intent', q.intent);
    if (q.intents) query = query.not('intent', 'is', null);
    if (q.language !== undefined)
      query = q.language === null ? query.is('language', null) : query.eq('language', q.language);
    if (q.languages) query = query.not('language', 'is', null);
    if (q.branded !== undefined) query = query.eq('branded', q.branded);
    const labels = q.modelLabel ?? 'none';
    if (labels === 'none') query = query.is('model_label', null);
    if (labels === 'split') query = query.not('model_label', 'is', null);
    if (q.brand !== undefined)
      query = q.brand === null ? query.is('brand_id', null) : query.eq('brand_id', q.brand);
    if (q.brandOrNone !== undefined) query = query.or(`brand_id.eq.${q.brandOrNone},brand_id.is.null`);
    if (q.prompt !== undefined) query = query.eq('prompt_version_id', q.prompt);
    if (q.check !== undefined) query = query.eq('check_id', q.check);
    const { data, error } = await query.order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read metric values: ${error.message}`);
    rows.push(...data.map((row) => metricRowOf(row)));
    if (data.length < PAGE) return rows;
  }
}

/** Every cell of a week (F4): one prompt on one engine in one check, branded ones included. */
export async function fetchCells(
  supabase: AppSupabase,
  projectId: string,
  week: string,
): Promise<StoredCell[]> {
  const rows = await fetchRows(supabase, projectId, {
    grain: 'prompt',
    weeks: [week],
    metrics: ['cell'],
    engines: true,
  });
  return rows.flatMap((row) => storedCellOf(row) ?? []);
}

/**
 * The weeks with numbers for the project, newest first: those with the client's overall mention
 * rate, which every computed week has (a number or the reason there is none).
 */
export async function fetchMetricWeeks(
  supabase: AppSupabase,
  projectId: string,
  clientBrandId: string,
  limit = 104,
): Promise<string[]> {
  const { data, error } = await supabase
    .from('metric_values')
    .select('week')
    .eq('project_id', projectId)
    .eq('grain', 'week')
    .eq('metric', 'mention_rate')
    .eq('brand_id', clientBrandId)
    .eq('branded', false)
    .is('engine', null)
    .is('intent', null)
    .is('language', null)
    .is('model_label', null)
    .order('week', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read the weeks: ${error.message}`);
  return [...new Set(data.map((row) => row.week))];
}

/** A project's brands, and the weeks with numbers for its client as soon as they name it; none without one. */
export async function withWeeks<
  B extends { readonly id: string; readonly role: string; readonly parent_brand_id?: string | null },
>(
  supabase: AppSupabase,
  projectId: string,
  read: Promise<B[]>,
  limit?: number,
): Promise<{ readonly brands: B[]; readonly weeks: string[] }> {
  const brands = await read;
  const client = brands.find((brand) => brand.role === 'client' && !brand.parent_brand_id);
  return { brands, weeks: client ? await fetchMetricWeeks(supabase, projectId, client.id, limit) : [] };
}

/** The project's closed checks scheduled from one day up to (not including) another, oldest first. */
export async function fetchChecksBetween(
  supabase: AppSupabase,
  projectId: string,
  from: string,
  to: string,
  promptVersionId?: string,
): Promise<CheckRow[]> {
  const checks: CheckRow[] = [];
  for (let start = 0; ; start += PAGE) {
    let query = supabase
      .from('checks')
      .select('*')
      .eq('project_id', projectId)
      .neq('status', 'open')
      .gte('scheduled_for', `${from}T00:00:00Z`)
      .lt('scheduled_for', `${to}T00:00:00Z`);
    if (promptVersionId !== undefined) query = query.eq('prompt_version_id', promptVersionId);
    const { data, error } = await query
      .order('scheduled_for')
      .order('id')
      .range(start, start + PAGE - 1);
    if (error) throw new Error(`Could not read checks: ${error.message}`);
    checks.push(...data);
    if (data.length < PAGE) return checks;
  }
}

/** The project's closed checks scheduled in a week, oldest first. */
export const fetchWeekChecks = (
  supabase: AppSupabase,
  projectId: string,
  week: string,
): Promise<CheckRow[]> => fetchChecksBetween(supabase, projectId, week, addWeeks(week, 1));

/** One check of the project, or null. */
export async function fetchCheck(
  supabase: AppSupabase,
  projectId: string,
  checkId: string,
): Promise<CheckRow | null> {
  const { data, error } = await supabase
    .from('checks')
    .select('*')
    .eq('project_id', projectId)
    .eq('id', checkId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the check: ${error.message}`);
  return data;
}

/** The day (UTC) a check was scheduled for, as the metric layer keys it. */
export const checkedOn = (check: Pick<CheckRow, 'scheduled_for'>): string =>
  new Date(check.scheduled_for).toISOString().slice(0, 10);
