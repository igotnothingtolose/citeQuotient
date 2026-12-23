import { RUNS_PER_CHECK, csvFileName } from '@cq/core';
import { processedCsv, type ProcessedRun } from '@cq/evidence';
import type { AnswerExportRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import type { CheckOfAnswers } from '../tracking/answers';
import { answersScope } from '../tracking/behind';
import { csvResponse } from '../tracking/export';
import { INTENT_LABELS, parseAnswersQuery, weekOf, type AnswersQuery } from '../tracking/filters';
import { fetchMetricWeeks, fetchProjectBrands } from '../tracking/reads';
import { json, workspaceFor, type Caller } from '../workspaces/api';
import { isUuid } from '../workspaces/ids';
import { fetchPromptVersions } from '../workspaces/projects';

/*
 * The processed CSV of the answers behind a number (step 09 section 4.7; SP-33): the answers the
 * list shows, with every filter it has, as what their extraction derived (brands, labels, sources
 * and flags), never their text or DataForSEO's JSON. A client who asks for every raw answer gets
 * this file and the evidence inside reports. Any member may download what the list shows them; it is
 * read with their own session, so row-level security decides (SP-05). Signed out is 401; a
 * workspace or project that is not the caller's is 404.
 */

/** The Data API returns at most 1,000 rows a request; answers_export pages at the same size. */
const PAGE = 1000;

/** Far more than any plan's answers of 30 days: a list longer than this is an error, not a file. */
const MAX_PAGES = 50;

/** What a file's name keeps of a cited page's title. */
const NAME_CHARS = 60;

/** Every answer of these checks that the list's filters keep, in the list's order. */
async function fetchExport(
  supabase: AppSupabase,
  projectId: string,
  checks: readonly CheckOfAnswers[],
  links: readonly string[] | null,
  query: AnswersQuery,
): Promise<AnswerExportRow[]> {
  if (checks.length === 0) return [];
  const rows: AnswerExportRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE;
    const { data, error } = await supabase.rpc('answers_export', {
      p_project_id: projectId,
      p_check_ids: checks.map((check) => check.id),
      p_engine: query.engine,
      p_brand_id: query.brand,
      p_phrase: query.phrase,
      p_run: query.run,
      p_flag: query.flag,
      p_limit: PAGE,
      p_offset: offset,
      p_link_ids: links === null ? null : [...links],
    });
    if (error) throw new Error(`Could not read answers: ${error.message}`);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
  throw new Error(`More than ${MAX_PAGES * PAGE} answers behind one number`);
}

/** GET /api/workspaces/:id/projects/:projectId/answers?…: the answers list's filters, as CSV. */
export async function answersCsvResponse(
  caller: Caller,
  workspaceId: string,
  projectId: string,
  params: URLSearchParams,
  origin: string,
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
    const query = parseAnswersQuery(params);
    const [brands, versions] = await Promise.all([
      fetchProjectBrands(caller.supabase, project.id),
      fetchPromptVersions(caller.supabase, project.id),
    ]);
    const versionById = new Map(versions.map((version) => [version.id, version]));
    const client = brands.find((brand) => brand.role === 'client');
    const weeks = client ? await fetchMetricWeeks(caller.supabase, project.id, client.id) : [];
    const scope = await answersScope(caller.supabase, project.id, query, versionById, weeks);
    const { checks, week, citing } = scope;
    if (week === null && citing === null) return json(404, { error: 'no_answers_yet' });
    const checkById = new Map(checks.map((check) => [check.id, check]));
    const answers = await fetchExport(caller.supabase, project.id, checks, citing?.links ?? null, query);
    const runs = answers.flatMap((row): ProcessedRun[] => {
      const check = checkById.get(row.check_id);
      const version = versionById.get(row.prompt_version_id);
      if (!check || !version) return [];
      return [
        {
          week: week ?? weekOf(new Date(check.scheduled_for)),
          checkedOn: check.checked_on,
          prompt: version.text,
          branded: check.is_branded,
          intent: INTENT_LABELS[version.intent],
          language: version.language,
          country: version.country,
          engine: row.engine,
          run: version.schedule === 'daily' ? 'Daily check' : `${row.run_index} of ${RUNS_PER_CHECK}`,
          modelLabel: row.model_label,
          capturedAt: row.captured_at,
          status: row.status,
          extraction:
            row.extraction_status === null
              ? null
              : {
                  status: row.extraction_status,
                  brands: row.brands ?? [],
                  citations: row.citations ?? [],
                  no_sources: row.no_sources ?? false,
                  cited_not_named: row.cited_not_named ?? false,
                  named_not_cited: row.named_not_cited ?? false,
                },
          card: `${origin}/w/${workspace.id}/projects/${project.id}/answers/${row.link_id}`,
        },
      ];
    });
    return csvResponse(
      processedCsv(runs, { client: client?.name ?? null }),
      citing
        ? csvFileName(project.brand_name, 'answers', 'citing', citing.cited.slice(0, NAME_CHARS), citing.from)
        : csvFileName(project.brand_name, 'answers', week ?? ''),
    );
  } catch (failure) {
    console.error(failure instanceof Error ? failure.message : 'Reading answers failed');
    return json(500, { error: 'unavailable' });
  }
}
