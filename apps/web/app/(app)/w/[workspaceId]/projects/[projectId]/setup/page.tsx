import {
  DAILY_RUNS_PER_CHECK,
  ENGINES,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  RUNS_PER_CHECK,
  nextCheckAt,
  slotWeekday,
  weeklySlotOf,
} from '@cq/core';
import type { Metadata } from 'next';
import { createClient } from '../../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { clientOf, fetchTrackedBrands, nameItems } from '../../../../../../../lib/workspaces/aliases';
import { domainLabelsView, fetchDomainLabels } from '../../../../../../../lib/workspaces/domain-labels';
import { WORKSPACE_MESSAGES } from '../../../../../../../lib/workspaces/messages';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { fetchRivalWebsites, rivalItems, topRivals } from '../../../../../../../lib/workspaces/rivals';
import { wantsDevanagari } from '../../../../../../../lib/workspaces/wizard';
import { LocalTime } from '../../../../../shell/local-time';
import { Empty, PageHead } from '../../../../../shell/parts';
import { AliasesCard } from './aliases-card';
import { DomainLabelsCard } from './domain-labels-card';
import { RivalsCard } from './rivals-card';

export const metadata: Metadata = { title: 'Project setup' };

const timesADay = (runs: number): string => (runs === 1 ? 'once' : `${runs} times`);

const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

/**
 * Project setup (prototype "Project setup"): the brand, its domains and schedule, the Aliases card,
 * where the client's names change after guided setup (step 08, F2-03), the Rivals card (step 11,
 * F4-07 and F4-09), and the Domain labels card, where the agency relabels cited domains (step 09,
 * F3-14). The facts sheet joins this page with the step that uses it (decision S08-03).
 */
export default async function ProjectSetupPage(
  props: PageProps<'/w/[workspaceId]/projects/[projectId]/setup'>,
) {
  const { workspaceId, projectId } = await props.params;
  const { relabel } = await props.searchParams;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}/setup`);
  const project = await requireProject(workspace.id, projectId);
  const supabase = await createClient();
  const [brands, domains, daily, labels] = await Promise.all([
    fetchTrackedBrands(supabase, workspace.id, project.id),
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
    fetchDomainLabels(supabase, project.id),
  ]);
  if (domains.error) throw new Error(`Could not read domains: ${domains.error.message}`);
  const client = clientOf(brands);
  const websites = await fetchRivalWebsites(supabase, topRivals(brands));
  const taken = Object.fromEntries([
    ...[...websites.values()].flat().map((site) => [site.domain, WORKSPACE_MESSAGES.rivalSiteTaken] as const),
    ...domains.data
      .flatMap((row) => (row.final_domain ? [row.domain, row.final_domain] : [row.domain]))
      .map((host) => [host, WORKSPACE_MESSAGES.rivalSiteOwn] as const),
  ]);
  const view = labels ? domainLabelsView(labels, relabel) : null;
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
        {client ? (
          <>
            <AliasesCard
              workspaceId={workspace.id}
              projectId={project.id}
              brandId={client.id}
              brandName={client.name}
              names={nameItems(client)}
            />
            <RivalsCard
              workspaceId={workspace.id}
              projectId={project.id}
              rivals={rivalItems(brands, websites)}
              taken={taken}
              devanagari={wantsDevanagari(project.market, [project.language])}
              updating={view?.recompute?.running ?? false}
            />
          </>
        ) : (
          <div className="card">
            <Empty title="No client brand yet">
              Guided setup names the brand and its aliases. This project was created without one.
            </Empty>
          </div>
        )}
      </div>
      {view ? (
        <div className="mt16">
          <DomainLabelsCard
            // A new "Relabel" link opens the card with its domain.
            key={view.start?.domain ?? ''}
            workspaceId={workspace.id}
            projectId={project.id}
            cited={view.cited}
            capped={view.capped}
            labels={view.labels}
            options={view.options}
            recompute={view.recompute}
            start={view.start}
          />
        </div>
      ) : null}
    </div>
  );
}
