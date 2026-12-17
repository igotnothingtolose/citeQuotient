import {
  DAILY_RUNS_PER_CHECK,
  ENGINES,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  RUNS_PER_CHECK,
  aliasScript,
  nextCheckAt,
  slotWeekday,
  weeklySlotOf,
} from '@cq/core';
import type { Metadata } from 'next';
import { createClient } from '../../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { fetchClientNames } from '../../../../../../../lib/workspaces/aliases';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { LocalTime } from '../../../../../shell/local-time';
import { Empty, PageHead } from '../../../../../shell/parts';
import { AliasesCard } from './aliases-card';

export const metadata: Metadata = { title: 'Project setup' };

const timesADay = (runs: number): string => (runs === 1 ? 'once' : `${runs} times`);

const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

/**
 * Project setup (prototype "Project setup"): the brand, its domains and schedule, and the Aliases
 * card, where the client's names change after guided setup (step 08, F2-03). Rivals, the facts
 * sheet and domain labels join this page with the steps that use them (decision S08-03).
 */
export default async function ProjectSetupPage(
  props: PageProps<'/w/[workspaceId]/projects/[projectId]/setup'>,
) {
  const { workspaceId, projectId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}/setup`);
  const project = await requireProject(workspace.id, projectId);
  const supabase = await createClient();
  const [names, domains, daily] = await Promise.all([
    fetchClientNames(supabase, project.id),
    supabase
      .from('project_domains')
      .select('domain, final_domain, is_primary')
      .eq('project_id', project.id)
      .order('is_primary', { ascending: false })
      .order('domain'),
    supabase
      .from('prompts')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', project.id)
      .eq('schedule', 'daily')
      .eq('status', 'active')
      .is('superseded_at', null),
  ]);
  if (domains.error) throw new Error(`Could not read domains: ${domains.error.message}`);
  const slot = weeklySlotOf(project.id);
  const next = nextCheckAt('weekly', slot, new Date());

  return (
    <div className="wrap">
      <PageHead title="Project setup" sub={project.name} />
      <div className="grid g2">
        <div className="card">
          <div className="card-h">
            <div className="t">
              <h3>Brand and domains</h3>
              <p>Every listed domain counts as the brand’s own. Redirects are followed.</p>
            </div>
          </div>
          {domains.data.map((row) => (
            <div key={row.domain} className="row between alias-row">
              <b>{row.domain}</b>
              <span className="small muted">
                {row.final_domain && row.final_domain !== row.domain ? `Ends on ${row.final_domain}` : null}
                {row.is_primary ? ' Primary' : null}
              </span>
            </div>
          ))}
          <dl className="kv mt12">
            <dt>Market</dt>
            <dd>{MARKET_LABELS[project.market]} · country level</dd>
            <dt>Language</dt>
            <dd>{LANGUAGE_LABELS[project.language]}</dd>
            <dt>Device</dt>
            <dd>Desktop</dd>
            <dt>Schedule</dt>
            <dd>
              Weekly, {WEEKDAYS[slotWeekday(slot)]} · {ENGINES.length} engines × {RUNS_PER_CHECK} runs
              {daily.count
                ? `; ${daily.count} daily ${daily.count === 1 ? 'prompt' : 'prompts'}, ${timesADay(DAILY_RUNS_PER_CHECK)} a day on each engine`
                : null}
            </dd>
            <dt>Next weekly check</dt>
            <dd>
              <LocalTime iso={next.toISOString()} />
            </dd>
          </dl>
          <p className="small muted mt12">
            A prompt that another project already tracks is checked in that project’s hour, so both share the
            same answers.
          </p>
        </div>
        {names ? (
          <AliasesCard
            workspaceId={workspace.id}
            projectId={project.id}
            brandName={names.name}
            aliases={names.aliases.map((alias) => ({
              id: alias.id,
              alias: alias.alias,
              matchCase: alias.match_case,
              devanagari: aliasScript(alias.alias) === 'devanagari',
            }))}
          />
        ) : (
          <div className="card">
            <Empty title="No client brand yet">
              Guided setup names the brand and its aliases. This project was created without one.
            </Empty>
          </div>
        )}
      </div>
    </div>
  );
}
