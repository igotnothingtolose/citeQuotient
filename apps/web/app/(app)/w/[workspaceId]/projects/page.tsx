import {
  MARKET_LABELS,
  MIN_PROMPTS_FOR_PRECISION,
  TILE_METRICS,
  METRIC_LABELS,
  nextCheckAt,
  weeklySlotOf,
} from '@cq/core';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { fetchAlertsOn, fetchOpenAlerts, openCounts, openIn } from '../../../../../lib/alerts/reads';
import { avatarColour, formatDate, initials } from '../../../../../lib/format';
import { createClient } from '../../../../../lib/supabase/server';
import { clientRow, clientsCsv, mdcTable, sortClients } from '../../../../../lib/tracking/clients';
import { fetchClientBrands, fetchMetricWeeks, fetchRows } from '../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { aheadOf } from '../../../../../lib/workspaces/ahead';
import { getPlanUsage } from '../../../../../lib/workspaces/plans';
import { listProjects } from '../../../../../lib/workspaces/projects';
import { CopyButton } from '../../../shell/copy-button';
import { Icon } from '../../../shell/icons';
import { LocalTime } from '../../../shell/local-time';
import { Empty, PageHead } from '../../../shell/parts';
import { Pill } from '../../../shell/tracking-parts';
import { NeedsAttention } from '../alerts/needs-attention';

export const metadata: Metadata = { title: 'All clients' };

/** Open alerts beside the table; the others are in the inbox. */
const ALERTS_SHOWN = 5;

/** "10.4 points" as the prototype's rows shorten it. */
const pts = (mdc: string | null) => (mdc ? mdc.replace(/ points$/, ' pts') : null);

/**
 * "All clients", the agency's home (step 08 section 4.7, F2-16): per client this week's four
 * numbers with their change in words, its non-branded prompts and the change they need to count as
 * real; real drops first, a warning under 25 prompts, and every row opens that client's overview.
 * A brand workspace goes to its one project.
 */
export default async function ProjectsPage(props: PageProps<'/w/[workspaceId]/projects'>) {
  const { workspaceId } = await props.params;
  const listed = aheadOf({ workspaceId }, (_, ids) => listProjects(ids.workspaceId));
  const reads = aheadOf({ workspaceId }, (supabase, ids) =>
    Promise.all([
      fetchClientBrands(supabase, ids.workspaceId),
      getPlanUsage(ids.workspaceId),
      openCounts(ids.workspaceId),
      fetchAlertsOn(supabase),
    ]),
  );
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects`);
  const projects = await listed;
  const agency = workspace.type === 'agency';
  if (!agency && projects[0]) redirect(`/w/${workspace.id}/projects/${projects[0].id}`);
  const base = `/w/${workspace.id}`;

  if (projects.length === 0)
    return (
      <div className="wrap">
        <PageHead
          title={agency ? 'All clients' : 'Your brand'}
          sub={agency ? 'Your client projects will show here.' : 'A brand workspace tracks one brand.'}
        />
        <div className="card">
          <Empty
            title={agency ? 'No client projects yet' : 'Your brand isn’t set up yet'}
            actions={
              <Link href={`${base}/projects/new`} className="btn pri">
                {agency ? 'Set up a client project' : 'Set up your brand'}
              </Link>
            }
          >
            {agency
              ? 'Each client project tracks one brand: its domain, aliases, rivals, facts and the prompts buyers ask. Guided setup checks each domain before tracking starts.'
              : 'Your project holds your domain, aliases, rivals, facts and the prompts buyers ask. Guided setup checks each domain before tracking starts.'}
          </Empty>
        </div>
      </div>
    );

  const supabase = await createClient();
  const [clients, usage, openByProject, alertsOn] = await reads;
  const [openAlerts, unsorted] = await Promise.all([
    fetchOpenAlerts(
      supabase,
      workspace.id,
      projects.map(({ id }) => id),
      ALERTS_SHOWN,
    ),
    Promise.all(
      projects.map(async (project) => {
        const client = clients.get(project.id) ?? null;
        const weeks = client ? await fetchMetricWeeks(supabase, project.id, client.id, 2) : [];
        const metricRows =
          client && weeks.length > 0
            ? await fetchRows(supabase, project.id, {
                weeks,
                metrics: TILE_METRICS,
                engine: null,
                intent: null,
                language: null,
                branded: false,
                brand: client.id,
              })
            : [];
        return clientRow(
          {
            id: project.id,
            name: project.name,
            detail: [project.domain, MARKET_LABELS[project.market]].filter(Boolean).join(' · '),
            paused: project.status === 'paused',
            nonBranded: project.nonBrandedPrompts,
          },
          client?.id ?? null,
          metricRows,
        );
      }),
    ),
  ]);
  const rows = sortClients(unsorted);

  const now = new Date();
  const nextCheck = (projectId: string) => nextCheckAt('weekly', weeklySlotOf(projectId), now).toISOString();
  const soonest = projects
    .filter((project) => project.status === 'active')
    .map((project) => nextCheck(project.id))
    .sort()[0];
  const latest = rows
    .map((row) => row.week)
    .filter((week): week is string => week !== null)
    .sort()
    .at(-1);
  const drops = rows.filter((row) => row.drop).length;
  const rises = rows.filter((row) => row.rise && !row.drop).length;
  const thin = rows.filter((row) => row.thin).length;
  const limit = usage.limits.prompts;

  return (
    <div className="wrap">
      <PageHead
        eyebrow={workspace.name}
        title="All clients"
        sub={`${latest ? `Week of ${formatDate(latest)}` : 'No checks yet'} · ${rows.length} client ${rows.length === 1 ? 'project' : 'projects'} · every prompt runs 3 times on 4 engines`}
        actions={
          <>
            <CopyButton text={clientsCsv(rows)} label="Copy CSV" />
            <Link href={`${base}/projects/new`} className="btn pri">
              <Icon name="plus" size={16} />
              New client project
            </Link>
          </>
        }
      />
      <div className="statgrid mb16">
        <div className="stat">
          <div className="k">Real drops this week</div>
          <div className="v" style={{ color: drops ? 'var(--warn)' : 'inherit' }}>
            {drops}
          </div>
          <div className="d">{drops ? 'Listed first below' : 'None this week'}</div>
        </div>
        <div className="stat">
          <div className="k">Real rises this week</div>
          <div className="v" style={{ color: 'var(--acc-ink)' }}>
            {rises}
          </div>
          <div className="d">Beyond each client’s normal swing</div>
        </div>
        <div className="stat">
          <div className="k">Below {MIN_PROMPTS_FOR_PRECISION} prompts</div>
          <div className="v">{thin}</div>
          <div className="d">Small moves read as normal swing</div>
        </div>
        <div className="stat">
          <div className="k">Next checks</div>
          <div className="v">{soonest ? <LocalTime iso={soonest} day /> : 'None scheduled'}</div>
          <div className="d">
            {limit === null
              ? `${usage.used.prompts} prompts in use`
              : `${usage.used.prompts} of ${limit} prompts in use`}
          </div>
        </div>
      </div>
      <div className="tblwrap">
        <table className="tbl stack clients-tbl">
          <thead>
            <tr>
              <th>Client</th>
              {TILE_METRICS.map((metric) => (
                <th key={metric}>{METRIC_LABELS[metric]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={row.paused ? 'click dim' : 'click'}>
                <td>
                  <Link href={`${base}/projects/${row.id}`} className="rowlink">
                    <span className="row nowrap" style={{ alignItems: 'flex-start' }}>
                      <span className="av" style={{ background: avatarColour(row.id) }} aria-hidden="true">
                        {initials(row.name)}
                      </span>
                      <span>
                        <b>{row.name}</b>
                        {row.paused ? (
                          <span className="tag" style={{ marginLeft: 8 }}>
                            Paused
                          </span>
                        ) : null}
                        <br />
                        <span className="muted small">{row.detail}</span>
                        <br />
                        <span className="muted small">
                          {row.nonBranded} non-branded {row.nonBranded === 1 ? 'prompt' : 'prompts'}
                          {row.week && row.mdc ? ` · real past ${pts(row.mdc) ?? ''}` : ''}
                        </span>
                      </span>
                    </span>
                  </Link>
                  {row.week && row.thin ? (
                    <div className="mt8" style={{ paddingLeft: 40 }}>
                      <span className="tag warn">
                        <Icon name="warn" size={12} />
                        &nbsp;Add prompts: only {row.nonBranded}
                      </span>
                    </div>
                  ) : null}
                </td>
                {row.week ? (
                  row.metrics.map((metric) => (
                    <td key={metric.metric} data-label={metric.label}>
                      <div className="metric-cell">
                        <span className="v">{metric.value}</span>
                        {metric.range ? <span className="ch">{metric.range}</span> : null}
                        <span className="ch">{metric.change ?? ' '}</span>
                        <span style={{ display: 'inline-block', marginTop: 4 }}>
                          <Pill pill={metric.pill} />
                        </span>
                      </div>
                    </td>
                  ))
                ) : (
                  <td colSpan={TILE_METRICS.length}>
                    <span className="pill p-dash">
                      <Icon name="clock" size={13} /> First check <LocalTime iso={nextCheck(row.id)} day />
                    </span>{' '}
                    <span className="muted small">
                      Baseline numbers arrive after the first check; change verdicts after the second.
                    </span>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted mt8">
        “Real past” is the smallest move each client’s prompt count can detect, for a metric near 35%. Smaller
        moves read as normal swing.
      </p>
      <div className="grid g2 mt16">
        <NeedsAttention
          workspaceId={workspace.id}
          projects={projects}
          alerts={openAlerts}
          open={openIn(openByProject, projects)}
          on={alertsOn}
        />
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>How a change counts as real</h3>
              <p>
                Each client’s numbers rest on its own non-branded prompts, so a bigger plan does not make them
                more precise.
              </p>
            </div>
          </div>
          <table className="tbl">
            <thead>
              <tr>
                <th className="r">Prompts</th>
                <th className="r">Answers a week</th>
                <th className="r">Change needed</th>
              </tr>
            </thead>
            <tbody>
              {mdcTable().map((line) => (
                <tr key={line.prompts}>
                  <td className="r">{line.prompts}</td>
                  <td className="r">{line.answers.toLocaleString('en-IN')}</td>
                  <td className="r">
                    <b>{pts(line.change)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small muted mt12">
            For a metric near 35%, at 95% confidence, with a design effect of 2.2 for repeat runs. A change is
            labelled real only when the clustered test clears 1.96.
          </p>
        </section>
      </div>
    </div>
  );
}
