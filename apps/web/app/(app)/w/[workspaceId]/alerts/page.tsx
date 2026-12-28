import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ALERT_TABS,
  ALERT_TAB_LABELS,
  alertsHref,
  parseAlertsQuery,
} from '../../../../../lib/alerts/address';
import { fetchAlertsOn } from '../../../../../lib/alerts/reads';
import { createClient } from '../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { aheadOf } from '../../../../../lib/workspaces/ahead';
import { listProjects } from '../../../../../lib/workspaces/projects';
import { Notice, PageHead } from '../../../shell/parts';
import { inboxTab } from './inbox-tab';
import { previewTab } from './preview-tab';
import { rulesTab } from './rules-tab';

export const metadata: Metadata = { title: 'Alerts' };

/**
 * The Alerts page (step 14 sections 4.4 to 4.6; F7-05 to F7-11): what the rules found and who was told,
 * how each project is watched, and how a message reads.
 */
export default async function AlertsPage(props: PageProps<'/w/[workspaceId]/alerts'>) {
  const { workspaceId } = await props.params;
  const reads = aheadOf({ workspaceId }, (supabase, ids) =>
    Promise.all([listProjects(ids.workspaceId), fetchAlertsOn(supabase)]),
  );
  const { user, workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/alerts`);
  const query = parseAlertsQuery(await props.searchParams);
  const supabase = await createClient();
  const [projects, on] = await reads;
  const base = `/w/${workspace.id}`;
  const now = new Date();
  const shared = { supabase, workspace, projects, now };

  const content = {
    inbox: () => inboxTab({ ...shared, page: query.page, on }),
    rules: () => rulesTab({ ...shared, user, asked: query.project, slack: query.slack }),
    preview: () => previewTab(shared),
  }[query.tab];

  return (
    <div className="wrap">
      <PageHead
        title="Alerts"
        sub="Email and Slack when something real changes: a share-of-voice drop beyond normal swing, a new rival, or an engine stating a wrong fact. One message per project per check."
      />
      <nav className="tabs" aria-label="Alerts">
        {ALERT_TABS.map((tab) => (
          <Link
            key={tab}
            href={alertsHref(base, { tab })}
            aria-current={query.tab === tab ? 'page' : undefined}
            scroll={false}
          >
            {ALERT_TAB_LABELS[tab]}
          </Link>
        ))}
      </nav>
      {on ? null : (
        <Notice tone="info" icon="info">
          <b>Alerts are not on yet.</b> The rules already look at every check, and nobody is told anything
          while we measure how often they would speak up over nothing. You can set everything up now.
        </Notice>
      )}
      {await content()}
    </div>
  );
}
