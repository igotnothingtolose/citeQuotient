import { EvidenceBody, RunComparisonView, evidenceCard, runComparison } from '@cq/evidence';
import '@cq/evidence/evidence.css';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fetchCardRuns } from '../../../../../../../../lib/evidence/runs';
import { readScreenshotOffer, screenshotView } from '../../../../../../../../lib/evidence/screenshots';
import { createClient } from '../../../../../../../../lib/supabase/server';
import { answersHref, queueHref, weekOf } from '../../../../../../../../lib/tracking/filters';
import { requireWorkspace } from '../../../../../../../../lib/workspaces/access';
import { isUuid } from '../../../../../../../../lib/workspaces/ids';
import { requireProject } from '../../../../../../../../lib/workspaces/projects';
import { CaptureTime, PermalinkButton } from '../../../../../../shell/evidence-parts';
import { Icon } from '../../../../../../shell/icons';
import { PageHead } from '../../../../../../shell/parts';
import { ScreenshotSection } from './screenshot';

export const metadata: Metadata = { title: 'Evidence' };

/**
 * One answer's evidence card (step 09 section 4.1; F3-01 to F3-13) at its permalink (F3-10): the
 * answer rendered from our stored copy (F3-15), its brands, sources, flags and ChatGPT's searches,
 * with tabs for the other runs and the runs compared. Only members of the workspace can open it;
 * anyone else, and any link outside this project, gets "not found" (step 09 section 4.4).
 */
export default async function EvidencePage(
  props: PageProps<'/w/[workspaceId]/projects/[projectId]/answers/[linkId]'>,
) {
  const { workspaceId, projectId, linkId } = await props.params;
  const { view } = await props.searchParams;
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/answers/${linkId}`,
  );
  const project = await requireProject(workspace.id, projectId);
  if (!isUuid(linkId)) notFound();
  const supabase = await createClient();
  const { data: record, error } = await supabase.rpc('evidence_answer', {
    p_project_id: project.id,
    p_link_id: linkId.toLowerCase(),
  });
  if (error) throw new Error(`Could not read the answer: ${error.message}`);
  if (!record) notFound();

  const base = `/w/${workspace.id}/projects/${project.id}`;
  const permalink = `${base}/answers/${record.link.id}`;
  const runs = await fetchCardRuns(supabase, record);
  const compare = view === 'compare' && runs.length > 1;
  // A Google answer's results page can be taken while DataForSEO still holds it (section 4.3).
  const screenshot = compare
    ? null
    : screenshotView(await readScreenshotOffer(supabase, record.link.id), workspace.id, project.id);
  // A brand the project does not track is reviewed in F4's queue, in the week of this answer (S09-05).
  const week = record.check ? weekOf(new Date(record.check.scheduled_for)) : null;
  const card = evidenceCard(record, { reviewHref: (brand) => queueHref(base, brand.name, week) });
  const { header } = card;
  const back = record.link.check_id
    ? answersHref(base, { check: record.link.check_id, engine: record.link.engine })
    : `${base}/answers`;

  return (
    <div className="wrap">
      <PageHead
        eyebrow={header.branded ? 'Branded prompt · Evidence' : 'Evidence'}
        title={<span lang={card.lang}>“{header.prompt}”</span>}
        sub={
          <>
            {header.engine}
            {compare ? null : (
              <>
                {' · '}
                {header.run} ·{' '}
                {header.capturedAt ? <CaptureTime iso={header.capturedAt} /> : 'Capture time not given'}
              </>
            )}
            {' · '}
            {header.model} · {header.country} · {header.language}
          </>
        }
        actions={
          <Link href={back} className="btn">
            <Icon name="arrowl" size={16} />
            Answers
          </Link>
        }
      />
      <div className="card">
        {runs.length > 1 ? (
          <nav className="tabs" aria-label="Runs of this prompt on this engine">
            {runs.map((run) => (
              <Link
                key={run.linkId}
                href={`${base}/answers/${run.linkId}`}
                aria-current={!compare && run.current ? 'page' : undefined}
              >
                {run.label}
              </Link>
            ))}
            <Link href={`${permalink}?view=compare`} aria-current={compare ? 'page' : undefined}>
              Compare runs
            </Link>
          </nav>
        ) : null}
        {compare ? (
          <RunComparisonView
            comparison={runComparison(runs, record.client, record.link.engine, record.prompt.id)}
          />
        ) : (
          <>
            <EvidenceBody
              card={card}
              // A website's class can be changed for the project (section 4.6, F3-14).
              sourceAction={(source) =>
                source.site ? (
                  <Link
                    className="btn sm ghost"
                    href={`${base}/setup?relabel=${encodeURIComponent(source.site)}#domain-labels`}
                  >
                    Relabel<span className="sr"> {source.site}</span>
                  </Link>
                ) : null
              }
              flagIcon={(tone) => (
                <Icon name={tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info'} size={17} />
              )}
            />
            {screenshot ? (
              <ScreenshotSection
                workspaceId={workspace.id}
                projectId={project.id}
                linkId={record.link.id}
                view={screenshot}
              />
            ) : null}
            <div className="row mt20">
              <PermalinkButton path={permalink} />
              <span className="small muted">
                Rendered from our stored copy, never fetched live. Raw answers are never exported.
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
