import { workspaceFor, json, type Caller } from '../workspaces/api';
import { isUuid } from '../workspaces/ids';
import { csvFileName, metricsCsv } from './csv';
import { mondayOf } from './filters';
import { fetchMetricWeeks, fetchProjectBrands, fetchRows } from './reads';
import { EXPORTED_METRICS } from './csv';

/*
 * The tracking screens' CSV downloads (F2-12): metrics only, never answers (SP-33). Any member may
 * download what the screens show them; the rows are read with their own session, so row-level
 * security decides what exists (SP-05). Signed out is 401; a workspace or project that is not the
 * caller's is 404.
 */

/** A UTF-8 byte order mark, so spreadsheets read Devanagari and ₹ correctly. */
const BOM = '﻿';

export function csvResponse(csv: string, fileName: string): Response {
  return new Response(`${BOM}${csv}`, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** GET /api/workspaces/:id/projects/:projectId/metrics?week=: a week's metrics, every scope. */
export async function projectMetricsResponse(
  caller: Caller,
  workspaceId: string,
  projectId: string,
  params: URLSearchParams,
): Promise<Response> {
  const workspace = await workspaceFor(caller, workspaceId, () => true);
  if (workspace instanceof Response) return workspace;
  if (!isUuid(projectId)) return json(404, { error: 'not_found' });
  const { data: project, error } = await caller.supabase
    .from('projects')
    .select('id, brand_name')
    .eq('workspace_id', workspace.id)
    .eq('id', projectId.toLowerCase())
    .neq('status', 'archived')
    .maybeSingle();
  if (error) return json(500, { error: 'unavailable' });
  if (!project) return json(404, { error: 'not_found' });
  try {
    const brands = await fetchProjectBrands(caller.supabase, project.id);
    const client = brands.find((brand) => brand.role === 'client');
    const weeks = client ? await fetchMetricWeeks(caller.supabase, project.id, client.id) : [];
    const asked = mondayOf(params.get('week'));
    const week = asked && weeks.includes(asked) ? asked : weeks[0];
    if (!week) return json(404, { error: 'no_metrics_yet' });
    const rows = await fetchRows(caller.supabase, project.id, {
      weeks: [week],
      metrics: EXPORTED_METRICS,
      modelLabel: 'any',
    });
    const names = new Map(brands.map((brand) => [brand.id, brand.name]));
    return csvResponse(
      metricsCsv(rows, (id) => names.get(id)),
      csvFileName(project.brand_name, 'metrics', week),
    );
  } catch (failure) {
    console.error(failure instanceof Error ? failure.message : 'Reading metrics failed');
    return json(500, { error: 'unavailable' });
  }
}
