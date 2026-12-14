import { LANGUAGE_LABELS, MARKET_LABELS } from '@cq/core';
import type { Metadata } from 'next';
import { formatDate } from '../../../../../../../lib/format';
import { createClient } from '../../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import {
  fetchClientAliases,
  fetchPromptVersions,
  promptHistories,
  requireProject,
  type PromptHistory,
} from '../../../../../../../lib/workspaces/projects';
import { Empty, PageHead } from '../../../../../shell/parts';
import { PromptEditor } from './prompt-editor';

export const metadata: Metadata = { title: 'Prompts' };

const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function PromptRows({
  prompts,
  workspaceId,
  aliases,
}: {
  prompts: readonly PromptHistory[];
  workspaceId: string;
  aliases: Parameters<typeof PromptEditor>[0]['aliases'];
}) {
  return (
    <div className="tblwrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Prompt</th>
            <th>Schedule</th>
            <th>
              <span className="sr">Edit</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {prompts.map(({ current, versions }) => (
            <tr key={current.id} className={current.status === 'paused' ? 'dim' : undefined}>
              <td style={{ minWidth: 240 }}>
                <b lang={current.language === 'hi' ? 'hi' : undefined}>{current.text}</b>
                <div className="row mt8" style={{ gap: 6 }}>
                  <span className="tag b">{capitalise(current.intent)}</span>
                  {current.is_branded ? <span className="tag info">Branded · reported apart</span> : null}
                  {current.language !== 'en' ? (
                    <span className="tag">{LANGUAGE_LABELS[current.language]}</span>
                  ) : null}
                  {current.status === 'paused' ? <span className="tag">Paused</span> : null}
                  {current.version > 1 ? <span className="tag b">v{current.version}</span> : null}
                </div>
                {versions.length > 1 ? (
                  <details className="mt8 small">
                    <summary>Version history ({versions.length})</summary>
                    <ol className="history">
                      {versions.map((version) => (
                        <li key={version.id}>
                          <span className="muted">
                            v{version.version} · {formatDate(version.created_at)}
                            {version.superseded_at
                              ? ` · replaced ${formatDate(version.superseded_at)}`
                              : ' · current'}
                          </span>
                          <br />
                          <span lang={version.language === 'hi' ? 'hi' : undefined}>{version.text}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
              </td>
              <td className="small">
                {capitalise(current.schedule)}
                <br />
                <span className="muted">{MARKET_LABELS[current.country]}</span>
              </td>
              <td>
                <PromptEditor
                  workspaceId={workspaceId}
                  promptId={current.id}
                  text={current.text}
                  version={current.version}
                  aliases={aliases}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The prompts a project tracks (F2-02), with each one's versions (F2-20). Branded prompts name the
 * client and are listed apart, outside the headline numbers (F2-03, F2-04). Results per engine
 * arrive with tracking (step 08).
 */
export default async function PromptsPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/prompts'>) {
  const { workspaceId, projectId } = await props.params;
  const { workspace } = await requireWorkspace(
    workspaceId,
    `/w/${workspaceId}/projects/${projectId}/prompts`,
  );
  const project = await requireProject(workspace.id, projectId);
  const supabase = await createClient();
  const [rows, aliases] = await Promise.all([
    fetchPromptVersions(supabase, project.id),
    fetchClientAliases(supabase, project.id),
  ]);
  const prompts = promptHistories(rows);
  const tracked = prompts.filter((prompt) => !prompt.current.is_branded);
  const branded = prompts.filter((prompt) => prompt.current.is_branded);

  return (
    <div className="wrap">
      <PageHead
        title="Prompts"
        sub={`${tracked.length} non-branded and ${branded.length} branded ${prompts.length === 1 ? 'prompt' : 'prompts'} for ${project.name}`}
      />
      {prompts.length === 0 ? (
        <div className="card">
          <Empty title="No prompts yet">
            Prompts are the questions buyers ask AI answer engines. They are added during guided setup.
          </Empty>
        </div>
      ) : (
        <>
          {tracked.length > 0 ? (
            <PromptRows prompts={tracked} workspaceId={workspace.id} aliases={aliases} />
          ) : null}
          {branded.length > 0 ? (
            <section className="mt24">
              <div className="card-h">
                <div className="t">
                  <h3>Branded prompts</h3>
                  <p>
                    These name {project.name}, so they are reported apart and kept out of the headline
                    numbers.
                  </p>
                </div>
              </div>
              <PromptRows prompts={branded} workspaceId={workspace.id} aliases={aliases} />
            </section>
          ) : null}
          <p className="small muted mt12">
            Editing a prompt saves a new version; the old version stays readable in its history.
          </p>
        </>
      )}
    </div>
  );
}
