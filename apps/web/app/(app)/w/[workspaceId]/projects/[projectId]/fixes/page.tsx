import { ENGINES } from '@cq/core';
import { readFixBrief, readNamed } from '@cq/source-gaps/stored';
import { briefNotes, sentenceName } from '@cq/source-gaps/words';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  FIX_VIEWS,
  FIX_VIEW_LABELS,
  fixesHref,
  parseFixesQuery,
  sourcesHref,
} from '../../../../../../../lib/sources/address';
import {
  answersOfFix,
  evidenceView,
  fixList,
  fixSub,
  presenceWords,
  questionLines,
  questionsOf,
  sharedEngines,
  targetsByFix,
} from '../../../../../../../lib/sources/fixes';
import { dueByDefault } from '../../../../../../../lib/sources/flows';
import { askedOf } from '../../../../../../../lib/sources/gaps';
import {
  fetchBrief,
  fetchFixTargets,
  fetchFixes,
  fetchPageOfFix,
  fetchPeople,
  fetchRequests,
  type FixOfList,
} from '../../../../../../../lib/sources/reads';
import { createClient } from '../../../../../../../lib/supabase/server';
import { fetchCells, fetchMetricWeeks } from '../../../../../../../lib/tracking/reads';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { ahead, aheadOf } from '../../../../../../../lib/workspaces/ahead';
import { clientOf, fetchTrackedBrands } from '../../../../../../../lib/workspaces/aliases';
import { fetchPromptVersions, requireProject } from '../../../../../../../lib/workspaces/projects';
import { Empty, PageHead } from '../../../../../shell/parts';
import { FixDrawer, type OpenFix } from './fix-drawer';
import { AddFix, type FixFormChoices } from './fix-form';
import { FixBoard, FixTable } from './fix-views';
import { Suggestions } from './suggestions';

export const metadata: Metadata = { title: 'Fix list' };

/**
 * The fix list (step 12 sections 4.5 to 4.7; F5-09 to F5-12): what to do about the gaps, who does it and
 * by when, the brief of each, and whether its questions moved after it was done. The worker writes the
 * briefs and the evidence; a person decides what is won.
 */
export default async function FixesPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/fixes'>) {
  const { workspaceId, projectId } = await props.params;
  const query = parseFixesQuery(await props.searchParams);
  const found = ahead(() => requireProject(workspaceId, projectId));
  const reads = aheadOf({ workspaceId, projectId }, (supabase, ids) =>
    Promise.all([
      fetchTrackedBrands(supabase, ids.workspaceId, ids.projectId),
      fetchFixes(supabase, ids.projectId),
      fetchFixTargets(supabase, ids.projectId),
      fetchPromptVersions(supabase, ids.projectId),
      fetchPeople(supabase, ids.workspaceId),
    ]),
  );
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}/fixes`);
  const project = await found;
  const base = `/w/${workspace.id}/projects/${project.id}`;
  const supabase = await createClient();
  const [brands, fixes, targets, versions, members] = await reads;
  const now = new Date();
  const client = clientOf(brands);
  const brand = client
    ? sentenceName(
        client.name,
        client.aliases.map(({ alias }) => alias),
      )
    : project.name;
  const people = members.map(({ user_id, name }) => ({ id: user_id, name }));
  const questions = questionsOf(versions);
  const { lines, open, suggestions } = fixList(fixes, { targets, questions, people, now });
  const choices: FixFormChoices = {
    workspaceId: workspace.id,
    projectId: project.id,
    people,
    questions,
  };

  const opened = async (fix: FixOfList): Promise<OpenFix> => {
    const of = targetsByFix(targets).get(fix.id) ?? [];
    const [written, requests, page, weeks] = await Promise.all([
      fetchBrief(supabase, project.id, fix.id),
      fetchRequests(supabase, project.id, 'brief', fix.id),
      fetchPageOfFix(supabase, project.id, fix),
      client ? fetchMetricWeeks(supabase, project.id, client.id, 1) : [],
    ]);
    const cells = weeks[0] ? await fetchCells(supabase, project.id, weeks[0]) : [];
    const brief = readFixBrief(written?.brief);
    const asked = questionLines(base, of, questions);
    return {
      fix,
      sub: fixSub(fix, people),
      brief,
      briefAt: written?.brief_at ?? null,
      asked: askedOf(requests, written?.brief_at ?? null, now),
      notes: briefNotes(fix.type, { payment: brief?.payment ?? null }, brand, readNamed(page?.named ?? [])),
      questions: asked,
      presence: client ? presenceWords(cells, of, questions, { id: client.id, short: brand }) : null,
      evidence: evidenceView(fix, of, questions, now),
      answers: answersOfFix(base, page, asked),
      edit: {
        id: fix.id,
        title: fix.title,
        page: fix.page_url,
        pageStays: fix.source_page_id !== null,
        dueOn: fix.due_on,
        notes: fix.notes,
        ownerRole: fix.owner_role,
        ownerId: fix.owner_id,
        promptIds: of.map((target) => target.prompt_id),
        engines: sharedEngines(of) ?? ENGINES,
        settled: fix.done_at !== null,
      },
    };
  };
  const shown = fixes.find((fix) => fix.id === query.fix);
  const drawer = shown ? await opened(shown) : null;

  return (
    <div className="wrap">
      <PageHead
        title="Fix list"
        sub={`${lines.length} ${lines.length === 1 ? 'fix' : 'fixes'} for ${project.name} · ${open} open. Each fix targets the questions it should move; “Won” needs before-and-after evidence.`}
        actions={
          <>
            <div className="seg" role="group" aria-label="View">
              {FIX_VIEWS.map((view) => (
                <Link
                  key={view}
                  href={fixesHref(base, { view })}
                  aria-current={query.view === view ? 'true' : undefined}
                  scroll={false}
                >
                  {FIX_VIEW_LABELS[view]}
                </Link>
              ))}
            </div>
            <AddFix {...choices} dueOn={dueByDefault(now)} />
          </>
        }
      />
      <Suggestions workspaceId={workspace.id} suggestions={suggestions} />
      {lines.length === 0 ? (
        <div className="card">
          <Empty
            title="No fixes yet"
            actions={
              <Link href={sourcesHref(base)} className="btn">
                Open Sources
              </Link>
            }
          >
            Make one from a page that lists rivals and not {brand}, or add your own. The monthly check of{' '}
            {project.domain ?? 'the client’s site'} adds what it finds.
          </Empty>
        </div>
      ) : query.view === 'board' ? (
        <FixBoard base={base} lines={lines} />
      ) : (
        <FixTable base={base} workspaceId={workspace.id} lines={lines} people={people} />
      )}
      <p className="small muted mt12">
        After a fix is marked Done, its target questions are watched. If {brand}’s presence on them rises
        beyond normal swing within 2 to 6 weeks, the tool suggests “Won” and a person confirms. Briefs are
        written by AI from your data; drafts in brand voice come later.
      </p>
      {drawer ? (
        <FixDrawer key={drawer.fix.id} base={base} view={query.view} open={drawer} choices={choices} />
      ) : null}
    </div>
  );
}
