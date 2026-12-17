import type { AliasRule } from '@cq/core';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { ProjectRow, PromptRow } from '../supabase/database';
import { createClient, type AppSupabase } from '../supabase/server';
import { isUuid } from './ids';

/**
 * Projects and their prompts, read with the person's own session (SP-05). Guided setup, which adds
 * projects, is step 07; tracking, which runs the prompts, is step 08.
 */

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  readonly market: ProjectRow['market'];
  readonly language: ProjectRow['language'];
  readonly status: ProjectRow['status'];
  /** The primary domain, when the project has one. */
  readonly domain: string | null;
  /** Current versions of active prompts, branded and not. */
  readonly activePrompts: number;
  /** Of those, the ones that do not name the client: what the headline numbers rest on (F2-04). */
  readonly nonBrandedPrompts: number;
}

export async function fetchProjects(supabase: AppSupabase, workspaceId: string): Promise<ProjectSummary[]> {
  const [projects, domains, prompts] = await Promise.all([
    supabase
      .from('projects')
      .select('id, brand_name, market, language, status, created_at')
      .eq('workspace_id', workspaceId)
      .neq('status', 'archived')
      .order('brand_name'),
    supabase
      .from('project_domains')
      .select('project_id, domain')
      .eq('workspace_id', workspaceId)
      .eq('is_primary', true),
    supabase
      .from('prompts')
      .select('project_id, is_branded')
      .eq('workspace_id', workspaceId)
      .eq('status', 'active')
      .is('superseded_at', null),
  ]);
  for (const result of [projects, domains, prompts]) {
    if (result.error) throw new Error(`Could not read projects: ${result.error.message}`);
  }
  return (projects.data ?? []).map((project) => ({
    id: project.id,
    name: project.brand_name,
    market: project.market,
    language: project.language,
    status: project.status,
    domain: domains.data?.find((row) => row.project_id === project.id)?.domain ?? null,
    activePrompts: prompts.data?.filter((row) => row.project_id === project.id).length ?? 0,
    nonBrandedPrompts:
      prompts.data?.filter((row) => row.project_id === project.id && !row.is_branded).length ?? 0,
  }));
}

export const listProjects = cache(async (workspaceId: string) =>
  fetchProjects(await createClient(), workspaceId),
);

/** A project of this workspace, or a 404. */
export async function requireProject(workspaceId: string, projectId: string): Promise<ProjectSummary> {
  if (!isUuid(projectId)) notFound();
  const project = (await listProjects(workspaceId)).find(
    (candidate) => candidate.id === projectId.toLowerCase(),
  );
  if (!project) notFound();
  return project;
}

/** Every version of every prompt of a project, oldest first. */
export async function fetchPromptVersions(supabase: AppSupabase, projectId: string): Promise<PromptRow[]> {
  const { data, error } = await supabase
    .from('prompts')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at')
    .order('version');
  if (error) throw new Error(`Could not read prompts: ${error.message}`);
  return data;
}

export interface PromptHistory {
  /** The first version's id: it stays the same however often the prompt is edited. */
  readonly id: string;
  /** The version people see and edit: the one nothing has superseded. */
  readonly current: PromptRow;
  /** Every version, newest first, the current one included. */
  readonly versions: readonly PromptRow[];
}

/**
 * Groups versions into prompts by following `supersedes_id` back to each first version (F2-20),
 * in the order the first versions were made, so an edited prompt keeps its place in the list.
 */
export function promptHistories(rows: readonly PromptRow[]): PromptHistory[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const position = new Map(rows.map((row, index) => [row.id, index]));
  return rows
    .filter((row) => row.superseded_at === null)
    .map((current) => {
      const versions: PromptRow[] = [];
      let row: PromptRow | undefined = current;
      while (row && versions.length <= rows.length) {
        versions.push(row);
        row = row.supersedes_id ? byId.get(row.supersedes_id) : undefined;
      }
      return { id: versions[versions.length - 1]?.id ?? current.id, current, versions };
    })
    .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

/**
 * The client's names, which make a prompt branded (F2-03): the client brand's own name and every
 * alias, with each alias's case rule.
 */
export async function fetchClientAliases(supabase: AppSupabase, projectId: string): Promise<AliasRule[]> {
  const { data: brands, error } = await supabase
    .from('brands')
    .select('id, name')
    .eq('project_id', projectId)
    .eq('role', 'client');
  if (error) throw new Error(`Could not read brands: ${error.message}`);
  if (brands.length === 0) return [];
  const { data: aliases, error: aliasError } = await supabase
    .from('brand_aliases')
    .select('alias, match_case')
    .in(
      'brand_id',
      brands.map((brand) => brand.id),
    );
  if (aliasError) throw new Error(`Could not read aliases: ${aliasError.message}`);
  return [
    ...brands.map((brand) => ({ alias: brand.name })),
    ...aliases.map((row) => ({ alias: row.alias, matchCase: row.match_case })),
  ];
}
