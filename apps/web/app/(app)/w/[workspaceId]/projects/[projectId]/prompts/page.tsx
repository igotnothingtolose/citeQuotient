import { nextCheckAt, remaining, weeklySlotOf, type MetricRow } from '@cq/core';
import type { Metadata } from 'next';
import type { AppSupabase } from '../../../../../../../lib/supabase/server';
import { answersHref } from '../../../../../../../lib/tracking/filters';
import { promptCells, promptsCsv, sensitivityNotice } from '../../../../../../../lib/tracking/prompts';
import { fetchProjectBrands, fetchRows, withWeeks } from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { ahead, aheadOf } from '../../../../../../../lib/workspaces/ahead';
import { getPlanUsage } from '../../../../../../../lib/workspaces/plans';
import {
  fetchClientAliases,
  fetchPromptVersions,
  promptHistories,
  requireProject,
} from '../../../../../../../lib/workspaces/projects';
import { canManageBilling } from '../../../../../../../lib/workspaces/roles';
import { CopyButton } from '../../../../../shell/copy-button';
import { Icon } from '../../../../../shell/icons';
import { Empty, PageHead } from '../../../../../shell/parts';
import { AddPrompt } from './add-prompt';
import { PromptTable, type TablePrompt } from './prompt-table';

export const metadata: Metadata = { title: 'Prompts' };

/** The weeks of metric rows the table reads: the latest check of every prompt checked lately. */
const CELL_WEEKS = 2;

/**
 * The prompts a project tracks (F2-02, step 08 sections 4.3 and 4.5), as the prototype lays them
 * out: the smallest change they can detect (F2-05), and per prompt its fields, its versions (F2-20)
 * and how many runs of its latest check named the client on each engine (F2-12), each count
 * linking to its answers (F2-17). Branded prompts are marked and reported apart (F2-03, F2-04).
 */
export default async function PromptsPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/prompts'>) {
  const { workspaceId, projectId } = await props.params;
  const found = ahead(() => requireProject(workspaceId, projectId));
  const cellsOf = async (supabase: AppSupabase, id: string) => {
    const { brands, weeks } = await withWeeks(supabase, id, fetchProjectBrands(supabase, id), CELL_WEEKS);
    const rows: MetricRow[] =
      weeks.length > 0
        ? await fetchRows(supabase, id, {
            weeks,
            metrics: ['mention_rate', 'cell'],
            grain: 'prompt',
            engines: true,
          })
        : [];
    return { brands, rows };
  };
  const reads = aheadOf({ workspaceId, projectId }, (supabase, ids) =>
    Promise.all([
      fetchPromptVersions(supabase, ids.projectId),
      fetchClientAliases(supabase, ids.projectId),
      cellsOf(supabase, ids.projectId),
      getPlanUsage(ids.workspaceId),
    ]),
  );
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/prompts`,
  );
  const project = await found;
  const [versions, aliases, { brands, rows }, usage] = await reads;
  const client = brands.find((brand) => brand.role === 'client') ?? null;
  const clientName = client?.name ?? project.name;

  const base = `/w/${workspace.id}/projects/${project.id}`;
  const prompts: TablePrompt[] = promptHistories(versions).map(({ id, current, versions: history }) => {
    const cells = promptCells(rows, current, { id: client?.id ?? '', name: clientName }).map((cell) => ({
      ...cell,
      href:
        cell.checkId && cell.named !== null
          ? answersHref(base, { check: cell.checkId, engine: cell.engine })
          : null,
    }));
    return {
      id,
      current,
      versions: history,
      cells,
      queued: current.status === 'active' && cells.every((cell) => cell.checkId === null),
    };
  });
  const active = prompts.filter(({ current }) => current.status === 'active');
  const nonBranded = active.filter(({ current }) => !current.is_branded).length;
  const branded = active.length - nonBranded;
  const paused = prompts.length - active.length;
  const notice = sensitivityNotice(
    nonBranded,
    { limit: usage.limits.daily_prompts, used: usage.used.daily_prompts },
    branded,
  );
  const dailyAllowed = usage.limits.daily_prompts === null || usage.limits.daily_prompts > 0;
  const limit = usage.limits.prompts;
  const workspaceUse =
    limit === null
      ? `${usage.used.prompts} prompts tracked across the workspace`
      : `${usage.used.prompts} of ${limit} prompts used across the workspace`;
  const csv = promptsCsv(prompts.map(({ current, cells }) => ({ prompt: current, cells })));

  const addPrompt = (
    <AddPrompt
      workspaceId={workspace.id}
      projectId={project.id}
      clientName={clientName}
      language={project.language}
      country={project.market}
      aliases={aliases}
      promptsLeft={remaining(limit, usage.used.prompts)}
      promptsLimit={limit}
      planName={usage.planName}
      dailyAllowed={dailyAllowed}
      nextCheck={nextCheckAt('weekly', weeklySlotOf(project.id), new Date()).toISOString()}
      billingHref={canManageBilling(workspace.role) ? `/w/${workspace.id}/billing` : null}
    />
  );

  return (
    <div className="wrap">
      <PageHead
        title="Prompts"
        sub={`${nonBranded} non-branded and ${branded} branded ${active.length === 1 ? 'prompt' : 'prompts'} for ${clientName}${paused > 0 ? ` · ${paused} paused` : ''} · ${workspaceUse}`}
        actions={
          <>
            {prompts.length > 0 ? <CopyButton text={csv} label="Copy CSV" /> : null}
            {addPrompt}
          </>
        }
      />
      {prompts.length === 0 ? (
        <div className="card">
          <Empty title="No prompts yet">
            Prompts are the questions buyers ask AI answer engines. Add the ones {clientName}’s buyers ask.
          </Empty>
        </div>
      ) : (
        <>
          <div className={`banner ${notice.warn ? 'warn' : 'acc'}`}>
            <Icon name={notice.warn ? 'warn' : 'info'} />
            <div className="t">
              <b>{notice.title}</b> {notice.body}
            </div>
          </div>
          <PromptTable
            workspaceId={workspace.id}
            clientName={clientName}
            prompts={prompts}
            aliases={aliases}
            dailyAllowed={dailyAllowed}
          />
          <p className="small muted mt12">
            Each cell shows how many of the 3 runs named {clientName} in the latest check; for a daily prompt,
            the runs of its last 3 days. Click any cell to read those answers. Editing a prompt saves a new
            version; its trend restarts at the edit and history is kept.
          </p>
        </>
      )}
    </div>
  );
}
