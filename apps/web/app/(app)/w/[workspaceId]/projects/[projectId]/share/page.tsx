import { liveViewPath } from '@cq/core';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { originFrom } from '../../../../../../../lib/auth/request';
import { formatDate, formatDateTime } from '../../../../../../../lib/format';
import { fetchViewLink, shownName } from '../../../../../../../lib/reports/view-link';
import { createClient } from '../../../../../../../lib/supabase/server';
import { requireWorkspace } from '../../../../../../../lib/workspaces/access';
import { ahead, aheadOf } from '../../../../../../../lib/workspaces/ahead';
import { requireProject } from '../../../../../../../lib/workspaces/projects';
import { viewLinkAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { CopyButton } from '../../../../../shell/copy-button';
import { ConfirmButton } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { Empty, Notice, PageHead } from '../../../../../shell/parts';
import { PasscodeSettings, SectionChoices } from './view-settings';

export const metadata: Metadata = { title: 'Client view link' };

/**
 * The project's live client view, as its people manage it (step 13 section 4.7; F6-12): the link, what it
 * shows, its passcode, and a new link in place of the old. Nothing is shared until somebody creates it.
 */
export default async function ShareLinkPage(props: PageProps<'/w/[workspaceId]/projects/[projectId]/share'>) {
  const { workspaceId, projectId } = await props.params;
  const found = ahead(() => requireProject(workspaceId, projectId));
  const linked = aheadOf({ projectId }, (supabase, ids) => fetchViewLink(supabase, ids.projectId));
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/projects/${projectId}/share`);
  const project = await found;
  const supabase = await createClient();
  const [link, shown, requestHeaders] = await Promise.all([
    linked,
    shownName(supabase, workspace),
    headers(),
  ]);

  const agency = workspace.type === 'agency';
  const title = agency ? 'Client view link' : 'Share link';
  const sub = !agency
    ? 'A view-only link to share with colleagues who don’t need a login.'
    : shown.whiteLabel
      ? `A live, view-only dashboard for ${project.name} in ${shown.name}’s branding, updated after every check. Client logins come later.`
      : `A live, view-only dashboard for ${project.name}, updated after every check. It carries our branding on your current plan, and yours on a paid Agency plan.`;
  const seen = agency ? 'the client sees' : 'your colleagues see';
  const ids = { workspaceId: workspace.id, projectId: project.id };

  if (!link)
    return (
      <div className="wrap">
        <PageHead title={title} sub={sub} />
        <div className="card">
          <Empty
            title="No link yet"
            actions={
              <ActionButton
                action={viewLinkAction}
                fields={{ ...ids, replaces: '' }}
                label="Create the link"
                busy="Creating…"
                className="btn pri"
                icon="link"
              />
            }
          >
            Nothing of {project.name} is shared until you create one. Then you choose what it shows, can add a
            passcode, and can stop it at any time.
          </Empty>
        </div>
      </div>
    );

  const url = `${originFrom(requestHeaders)}${liveViewPath(link.agency_path, link.token)}`;
  return (
    <div className="wrap">
      <PageHead
        title={title}
        sub={sub}
        actions={
          <a className="btn pri" href={url} target="_blank" rel="noreferrer">
            <Icon name="eye" size={16} />
            Open as {seen} it
          </a>
        }
      />
      {workspace.status === 'active' ? null : (
        <Notice tone="warn" icon="warn">
          This workspace is scheduled for deletion, so the link shows your contact details instead. It works
          again if the deletion is cancelled.
        </Notice>
      )}
      <div className="grid g21">
        <div className="stack">
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Link</h3>
              </div>
            </div>
            <div className="row nowrap mb12">
              <input type="text" className="mono" readOnly value={url} aria-label={title} />
              <CopyButton text={url} label="Copy" />
            </div>
            <dl className="kv">
              <dt>Created</dt>
              <dd>{formatDate(link.created_at)}</dd>
              <dt>Views</dt>
              <dd>
                {link.views} ·{' '}
                {link.last_viewed_at ? `last ${formatDateTime(link.last_viewed_at)}` : 'not opened yet'}
                <div className="small muted">Openings by this workspace’s own people are not counted.</div>
              </dd>
              <dt>Shows</dt>
              <dd>
                {project.name} only. No sign-in, no editing, no settings or billing
                {agency ? ', no other client' : ''}.
              </dd>
            </dl>
          </section>
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Sections shown</h3>
                <p>Choose what {seen}. Changes apply at once.</p>
              </div>
            </div>
            <SectionChoices workspaceId={workspace.id} linkId={link.id} sections={link.sections ?? []} />
          </section>
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Passcode</h3>
                <p>Optional. Anyone with the link also needs the passcode.</p>
              </div>
            </div>
            <PasscodeSettings workspaceId={workspace.id} linkId={link.id} on={link.has_passcode} />
          </section>
        </div>
        <div className="stack">
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Revoke the link</h3>
                <p>
                  The old link stops working at once and shows your contact details. A new link is issued.
                </p>
              </div>
            </div>
            <ConfirmButton
              action={viewLinkAction}
              fields={{ ...ids, replaces: link.id }}
              label="Revoke and issue a new link"
              className="btn danger"
              icon="refresh"
              title="Revoke this link?"
              text="The current link stops working straight away. Anyone who opens it sees your contact details. A new link is issued for you to share, with the same sections and passcode."
              confirm="Revoke and reissue"
              danger
            />
          </section>
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>When links stop working</h3>
              </div>
            </div>
            <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
              <li>When you revoke them</li>
              <li>When the project is archived</li>
              <li>When the workspace is cancelled or deleted</li>
            </ul>
            <p className="small muted mt12">
              A stopped link shows {shown.name}’s contact details, never ours.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
