import '@cq/audit/report.css';
import { agencyPath } from '@cq/core';
import { clientReportBranding } from '@cq/reports';
import '@cq/reports/report.css';
import { PRODUCT } from '@cq/ui/brand';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { originFrom } from '../../../../../../../lib/auth/request';
import { domainRecords } from '../../../../../../../lib/email/domain';
import { reportsAddress } from '../../../../../../../lib/email/send';
import {
  REPORT_TABS,
  REPORT_TAB_LABELS,
  parseReportsQuery,
  reportsHref,
} from '../../../../../../../lib/reports/address';
import {
  fetchArchive,
  fetchDeliveries,
  fetchMadeReport,
  fetchRecipients,
  fetchReportLinks,
  fetchSchedules,
} from '../../../../../../../lib/reports/reads';
import { periodOptions } from '../../../../../../../lib/reports/schedule';
import { sentOn } from '../../../../../../../lib/reports/shared';
import { canReadFiles } from '../../../../../../../lib/storage';
import { createClient } from '../../../../../../../lib/supabase/server';
import { withWeeks } from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { ahead, aheadOf } from '../../../../../../../lib/workspaces/ahead';
import { fetchTrackedBrands } from '../../../../../../../lib/workspaces/aliases';
import { fetchBranding, namesUs } from '../../../../../../../lib/workspaces/branding';
import { WORKSPACE_MESSAGES } from '../../../../../../../lib/workspaces/messages';
import { getPlanUsage } from '../../../../../../../lib/workspaces/plans';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { canManageTeam } from '../../../../../../../lib/workspaces/roles';
import { Icon } from '../../../../../shell/icons';
import { Notice, PageHead } from '../../../../../shell/parts';
import { RefreshEvery } from '../../../../../shell/refresh-every';
import { GenerateButton } from './generate-button';
import { ReportTab } from './report-tab';
import { ScheduleTab } from './schedule-tab';
import { SentTab } from './sent-tab';
import { Unsent } from './unsent';

export const metadata: Metadata = { title: 'Reports' };

/** Weeks with numbers that "Generate now" looks back over: a little more than a year. */
const WEEKS_BACK = 58;

/**
 * A project's reports (step 13 sections 4.3 and 4.5; F6-06, F6-11): when they go out and to whom, those
 * that wait for approval, every one that has been made and what became of it, and each as its client
 * sees it.
 */
export default async function ReportsPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/reports'>) {
  const { workspaceId, projectId } = await props.params;
  const found = ahead(() => requireProject(workspaceId, projectId));
  const reads = aheadOf({ workspaceId, projectId }, (supabase, ids) =>
    Promise.all([
      withWeeks(
        supabase,
        ids.projectId,
        fetchTrackedBrands(supabase, ids.workspaceId, ids.projectId),
        WEEKS_BACK,
      ),
      getPlanUsage(ids.workspaceId),
      fetchBranding(supabase, ids.workspaceId),
      fetchSchedules(supabase, ids.projectId),
      fetchRecipients(supabase, ids.projectId),
      fetchArchive(supabase, ids.projectId, 1),
    ]),
  );
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/reports`,
  );
  const project = await found;
  const query = parseReportsQuery(await props.searchParams);
  const supabase = await createClient();
  const now = new Date();
  const [{ weeks }, usage, branding, schedules, recipients, newest] = await reads;
  const requestHeaders = await headers();

  const agency = workspace.type === 'agency';
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const ids = { workspaceId: workspace.id, projectId: project.id };
  const origin = originFrom(requestHeaders);
  const { host } = new URL(origin);
  // Whom the next report comes from; each keeps the branding it was made with (S13-14).
  const look = clientReportBranding({
    whiteLabel: usage.whiteLabel,
    workspaceName: workspace.name,
    branding,
    ownerEmail: null,
    product: { name: PRODUCT.name, url: '' },
  });
  const allowed = usage.tracking && !usage.ended;
  const canReport = allowed && project.status === 'active' && workspace.status === 'active';
  const kind = query.tab === 'weekly' ? 'weekly' : 'monthly';

  const body = async () => {
    if (query.tab === 'schedule') {
      const address = reportsAddress();
      return (
        <ScheduleTab
          ids={ids}
          market={project.market}
          schedules={schedules}
          recipients={recipients}
          delivery={{
            sender: look.sender,
            address,
            replyTo: look.replyTo,
            path: agencyPath(look.owner === 'ours' ? workspace.name : look.name),
            host,
            records: address === null ? null : await domainRecords(address),
            brandingHref: agency && canManageTeam(workspace.role) ? `/w/${workspace.id}/branding` : null,
          }}
          canReport={canReport}
          now={now}
        />
      );
    }
    if (query.tab === 'sent') {
      const { lines, more } =
        query.page === 1 ? newest : await fetchArchive(supabase, project.id, query.page);
      const shown = lines.map((line) => line.id);
      const [deliveries, links] = await Promise.all([
        fetchDeliveries(supabase, shown),
        fetchReportLinks(supabase, shown),
      ]);
      return (
        <SentTab
          ids={ids}
          base={base}
          page={query.page}
          more={more}
          lines={lines}
          deliveries={deliveries}
          links={links}
          recipients={recipients}
          canReport={canReport}
          canReadFiles={canReadFiles()}
          now={now}
        />
      );
    }
    const made = await fetchMadeReport(supabase, project.id, kind, query.report);
    const [deliveries, links] = await Promise.all([
      fetchDeliveries(supabase, made ? [made.id] : []),
      fetchReportLinks(supabase, made ? [made.id] : []),
    ]);
    return (
      <ReportTab
        ids={ids}
        base={base}
        kind={kind}
        schedule={schedules[kind]}
        made={made}
        asked={query.report !== null}
        link={made ? links.get(made.id) : undefined}
        deliveries={deliveries}
        origin={origin}
        sentOn={made ? sentOn(made, project.market) : null}
        canReadFiles={canReadFiles()}
        now={now}
      />
    );
  };
  const content = await body();

  const { lines } = newest;
  // Something the worker finishes within minutes: a report somebody asked for, or a PDF.
  const soon = lines.some(
    (line) => (line.state === 'preparing' && line.send_on === null) || line.pdf_state === 'pending',
  );
  return (
    <div className="wrap">
      <PageHead
        title="Reports"
        sub={
          !agency
            ? 'Scheduled reports for your team.'
            : usage.whiteLabel
              ? `Scheduled reports for ${project.name} in ${look.name}’s branding, as a link and a PDF. Our product name appears ${namesUs(host) ? 'only in their web address' : 'nowhere in them'}.`
              : `Scheduled reports for ${project.name}, as a link and a PDF. They carry our branding on your current plan, and yours on a paid Agency plan.`
        }
        actions={
          <>
            <Link className="btn" href={reportsHref(base, { tab: 'monthly' })}>
              <Icon name="eye" size={16} />
              Preview monthly
            </Link>
            <GenerateButton {...ids} options={periodOptions(weeks, now)} start={kind} disabled={!canReport} />
          </>
        }
      />
      {soon ? <RefreshEvery seconds={5} /> : null}
      {workspace.status !== 'active' ? (
        <Notice tone="warn" icon="warn">
          This workspace is scheduled for deletion, so no new reports are made, and the links of sent ones
          show your contact details instead. Both start again if the deletion is cancelled.
        </Notice>
      ) : !allowed ? (
        <Notice tone="info" icon="info">
          {WORKSPACE_MESSAGES.noReports} Reports already made stay here.
        </Notice>
      ) : project.status === 'paused' ? (
        <Notice tone="info" icon="info">
          {WORKSPACE_MESSAGES.projectPaused}
        </Notice>
      ) : null}
      <Unsent ids={ids} base={base} lines={lines} recipients={recipients} canReport={canReport} now={now} />
      <nav className="tabs" aria-label="Reports">
        {REPORT_TABS.map((name) => (
          <Link
            key={name}
            href={reportsHref(base, { tab: name })}
            aria-current={query.tab === name ? 'page' : undefined}
            scroll={false}
          >
            {REPORT_TAB_LABELS[name]}
          </Link>
        ))}
      </nav>
      {content}
    </div>
  );
}
