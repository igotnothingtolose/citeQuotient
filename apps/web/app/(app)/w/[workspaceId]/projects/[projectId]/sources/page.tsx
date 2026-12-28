import { findMetric, nextCheckAt, weeklySlotOf } from '@cq/core';
import { readSiteFindings } from '@cq/source-gaps/stored';
import { sellsSoftware, sentenceName } from '@cq/source-gaps/words';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  SOURCE_TABS,
  SOURCE_TAB_LABELS,
  parseSourcesQuery,
  sourcesHref,
} from '../../../../../../../lib/sources/address';
import { askedOf, basisLine, gapsView, pagesToCome } from '../../../../../../../lib/sources/gaps';
import {
  fetchFixesOfSources,
  fetchOwnPages,
  fetchPagesOfSite,
  fetchReadPages,
  fetchRequests,
  fetchSiteCheck,
  fetchSites,
  fetchSnapshot,
  fetchUnreadPages,
} from '../../../../../../../lib/sources/reads';
import { nextSiteCheck, siteCheckView } from '../../../../../../../lib/sources/site-check';
import {
  citationShareView,
  daysWords,
  ownLines,
  pageLines,
  profilesInDoubt,
  siteLines,
  windowsWords,
} from '../../../../../../../lib/sources/sites';
import { createClient } from '../../../../../../../lib/supabase/server';
import { fetchMetricWeeks, fetchRows, fetchUpdating } from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { ahead, aheadOf } from '../../../../../../../lib/workspaces/ahead';
import { clientOf, fetchTrackedBrands } from '../../../../../../../lib/workspaces/aliases';
import { getPlanUsage } from '../../../../../../../lib/workspaces/plans';
import { fetchPromptVersions, requireProject } from '../../../../../../../lib/workspaces/projects';
import { topRivals } from '../../../../../../../lib/workspaces/rivals';
import { Icon } from '../../../../../shell/icons';
import { LocalTime } from '../../../../../shell/local-time';
import { Empty, Notice, PageHead } from '../../../../../shell/parts';
import { CheckTab } from './check-tab';
import { GapsTab, type TabOf } from './gaps-tab';
import { OwnTab } from './own-tab';
import { SitePages, SitesTab } from './sites-tab';

export const metadata: Metadata = { title: 'Sources' };

/**
 * The Sources screen (step 12; F5-01 to F5-08, F5-13): the pages answers cite, whom they help, and what
 * the client's own site lacks. Every count was made by the metric layer over 30 days and stored by the
 * worker (SP-34), and opens the answers it counts (F2-17).
 */
export default async function SourcesPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/sources'>) {
  const { workspaceId, projectId } = await props.params;
  const query = parseSourcesQuery(await props.searchParams);
  const found = ahead(() => requireProject(workspaceId, projectId));
  const reads = aheadOf({ workspaceId, projectId }, (supabase, ids) =>
    Promise.all([
      fetchTrackedBrands(supabase, ids.workspaceId, ids.projectId),
      fetchSnapshot(supabase, ids.projectId),
      getPlanUsage(ids.workspaceId),
    ]),
  );
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/sources`,
  );
  const project = await found;
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, snapshot, plan] = await reads;
  // As the schedule sees it: nothing is checked for a paused client, or once the trial is over (S07-04).
  const tracked = project.status === 'active' && plan.tracking && !plan.ended;
  const client = clientOf(brands);
  const now = new Date();
  const brand = client
    ? sentenceName(
        client.name,
        client.aliases.map(({ alias }) => alias),
      )
    : project.name;
  const tab: TabOf = { base, workspaceId: workspace.id, projectId: project.id, brand };

  const body = async () => {
    if (query.tab === 'check') {
      const [check, requests, fixes] = await Promise.all([
        fetchSiteCheck(supabase, project.id),
        fetchRequests(supabase, project.id, 'site_check'),
        fetchFixesOfSources(supabase, project.id),
      ]);
      const findings = check ? readSiteFindings(check.findings) : null;
      return (
        <CheckTab
          tab={tab}
          domain={findings?.domain ?? project.domain}
          check={
            check && findings
              ? {
                  checkedAt: check.checked_at,
                  pages: check.pages,
                  view: siteCheckView(findings, {
                    brand,
                    rivals: topRivals(brands).map((rival) => rival.name),
                    fixes,
                  }),
                }
              : null
          }
          next={tracked ? nextSiteCheck(now) : null}
          asked={askedOf(requests, check?.checked_at ?? null, now)}
        />
      );
    }
    if (!client || !snapshot) {
      const next = nextCheckAt('weekly', weeklySlotOf(project.id), now);
      return (
        <div className="card">
          <Empty title={client ? 'No data yet' : 'No client brand yet'}>
            {!client ? (
              'Sources are read for a client, so they start once the project has one.'
            ) : tracked ? (
              <>
                The pages answers cite appear after the first check, at <LocalTime iso={next.toISOString()} />
                .
              </>
            ) : (
              'The pages answers cite appear after the first check, once the client is tracked.'
            )}
          </Empty>
        </div>
      );
    }
    if (query.tab === 'gaps') {
      const [pages, unread, sites, fixes, requests, versions] = await Promise.all([
        fetchReadPages(supabase, project.id),
        fetchUnreadPages(supabase, project.id),
        fetchSites(supabase, project.id),
        fetchFixesOfSources(supabase, project.id),
        fetchRequests(supabase, project.id, 'page_check'),
        fetchPromptVersions(supabase, project.id),
      ]);
      // As the worker reads them for the briefs: the questions asked now that do not name the client.
      const asked = versions.filter(
        (version) => version.superseded_at === null && version.status === 'active' && !version.is_branded,
      );
      return (
        <GapsTab
          tab={tab}
          view={gapsView(pages, {
            brand,
            software: sellsSoftware(asked.map((version) => version.text)),
            fixes,
            requests,
            now,
          })}
          archive={query.archive}
          toCome={pagesToCome(unread, sites)}
        />
      );
    }
    if (query.tab === 'sites') {
      const { site } = query;
      const [sites, pages] = await Promise.all([
        fetchSites(supabase, project.id),
        site === null ? [] : fetchPagesOfSite(supabase, project.id, site),
      ]);
      if (site !== null)
        return (
          <SitePages
            tab={tab}
            site={site}
            counted={sites.find((each) => each.site === site)}
            pages={pageLines(pages, brand)}
          />
        );
      const names = new Map(brands.map((each) => [each.id, each.name]));
      return (
        <SitesTab
          tab={tab}
          lines={siteLines(sites)}
          profiles={profilesInDoubt(sites, (id) => names.get(id))}
        />
      );
    }
    const [pages, weeks] = await Promise.all([
      fetchOwnPages(supabase, project.id),
      fetchMetricWeeks(supabase, project.id, client.id),
    ]);
    const latest = weeks[0];
    const share = latest
      ? findMetric(
          await fetchRows(supabase, project.id, {
            weeks: [latest],
            metrics: ['citation_share'],
            engine: null,
          }),
          { week: latest, metric: 'citation_share', brand_id: client.id },
        )
      : undefined;
    return (
      <OwnTab
        tab={tab}
        domain={project.domain}
        share={citationShareView(share, brand)}
        lines={ownLines(pages)}
        days={daysWords(snapshot, now)}
        windows={windowsWords(snapshot)}
      />
    );
  };
  const [content, updating] = await Promise.all([body(), fetchUpdating(supabase, project.id)]);

  return (
    <div className="wrap">
      <PageHead
        title="Sources"
        sub={`Pages AI cites for ${project.name}’s questions over the ${daysWords(snapshot, now)}, who they help, and what to fix on ${project.domain ?? 'its site'}.`}
      />
      <nav className="tabs" aria-label="Sources">
        {SOURCE_TABS.map((name) => (
          <Link
            key={name}
            href={sourcesHref(base, { tab: name })}
            aria-current={query.tab === name ? 'page' : undefined}
            scroll={false}
          >
            {SOURCE_TAB_LABELS[name]}
          </Link>
        ))}
      </nav>
      {updating && query.tab !== 'check' ? (
        <Notice tone="info" icon="refresh">
          Numbers are being updated from the stored answers. The counts here follow within a few hours.
        </Notice>
      ) : null}
      {content}
      {snapshot && query.tab !== 'check' ? (
        <p className="small muted mt16">
          <Icon name="info" size={14} /> {basisLine(snapshot)} Counted{' '}
          <LocalTime iso={snapshot.computed_at} />.
        </p>
      ) : null}
    </div>
  );
}
