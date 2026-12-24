import Link from 'next/link';
import { alertsHref } from '../../../../../lib/alerts/address';
import { alertCard, type InboxProject } from '../../../../../lib/alerts/inbox';
import {
  fetchAlertRecipients,
  fetchAlertSettings,
  fetchInbox,
  fetchNotices,
} from '../../../../../lib/alerts/reads';
import { fetchPeople } from '../../../../../lib/sources/reads';
import type { AppSupabase } from '../../../../../lib/supabase/server';
import type { WorkspaceSummary } from '../../../../../lib/workspaces/access';
import { clientOf, fetchTrackedBrands } from '../../../../../lib/workspaces/aliases';
import type { ProjectSummary } from '../../../../../lib/workspaces/projects';
import {
  fetchOwnDomains,
  fetchRivalWebsites,
  rivalsFull,
  takenSites,
  topRivals,
} from '../../../../../lib/workspaces/rivals';
import { canManageTeam } from '../../../../../lib/workspaces/roles';
import { wantsDevanagari } from '../../../../../lib/workspaces/wizard';
import { Empty } from '../../../shell/parts';
import { Inbox, type BrandChoices } from './inbox';

/** What a new brand of this project can become. */
async function brandChoices(
  supabase: AppSupabase,
  workspaceId: string,
  project: ProjectSummary,
): Promise<BrandChoices> {
  const [brands, domains] = await Promise.all([
    fetchTrackedBrands(supabase, workspaceId, project.id),
    fetchOwnDomains(supabase, project.id),
  ]);
  const websites = await fetchRivalWebsites(supabase, topRivals(brands));
  const client = clientOf(brands);
  return {
    client: client && { id: client.id, name: client.name },
    taken: takenSites(
      domains,
      [...websites.values()].flat().map((site) => site.domain),
    ),
    devanagari: wantsDevanagari(project.market, [project.language]),
    full: rivalsFull(brands),
  };
}

/** Everything the rules found, whoever was told (F7-05, F7-11): open alerts first, then the closed ones. */
export async function inboxTab({
  supabase,
  workspace,
  projects,
  page,
  on,
  now,
}: {
  supabase: AppSupabase;
  workspace: WorkspaceSummary;
  projects: readonly ProjectSummary[];
  page: number;
  /** Whether alerts are on for everybody (S14-20). */
  on: boolean;
  now: Date;
}) {
  const base = `/w/${workspace.id}`;
  const [{ alerts, more }, settings, lists, people] = await Promise.all([
    fetchInbox(
      supabase,
      workspace.id,
      projects.map(({ id }) => id),
      page,
    ),
    fetchAlertSettings(supabase, workspace.id),
    fetchAlertRecipients(supabase, workspace.id),
    fetchPeople(supabase, workspace.id),
  ]);
  if (alerts.length === 0)
    return (
      <div className="card">
        {page > 1 ? (
          <Empty title="No older alerts">
            <Link href={alertsHref(base)}>Back to the latest ones</Link>
          </Empty>
        ) : (
          <Empty title="No alerts">
            {on
              ? 'No rule has found a real change so far. When one does, it is listed here, whoever is told.'
              : 'What the rules find is listed here once alerts are on.'}
          </Empty>
        )}
      </div>
    );

  const undecided = new Set(
    alerts
      .filter((alert) => alert.rule === 'new_rival' && alert.closed_at === null)
      .map((alert) => alert.project_id),
  );
  const [notices, choices] = await Promise.all([
    fetchNotices(
      supabase,
      alerts.map(({ id }) => id),
    ),
    Promise.all(
      projects
        .filter(({ id }) => undecided.has(id))
        .map(async (project) => [project.id, await brandChoices(supabase, workspace.id, project)] as const),
    ),
  ]);
  const watched = projects.map(({ id, name }): [string, InboxProject] => {
    const own = settings.get(id);
    const until = own?.muted_until ?? null;
    return [
      id,
      {
        id,
        name,
        mutedUntil: until !== null && Date.parse(until) > now.getTime() ? until : null,
        unheard: !lists.has(id) && !own?.slack_channel_id,
      },
    ];
  });
  const context = {
    workspace: workspace.id,
    projects: new Map(watched),
    people: new Map(people.map((person) => [person.user_id, person.name])),
    notices,
    now,
  };
  return (
    <>
      <Inbox
        workspaceId={workspace.id}
        cards={alerts.map((alert) => alertCard(alert, context))}
        choices={Object.fromEntries(choices)}
        canMute={canManageTeam(workspace.role)}
      />
      {page > 1 || more ? (
        <nav className="row between mt12 small" aria-label="Pages of alerts">
          {page > 1 ? <Link href={alertsHref(base, { page: page - 1 })}>Newer alerts</Link> : <span />}
          {more ? <Link href={alertsHref(base, { page: page + 1 })}>Older alerts</Link> : null}
        </nav>
      ) : null}
    </>
  );
}
