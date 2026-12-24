import type { MessageItem } from '@cq/alerts';
import { Logo, PRODUCT } from '@cq/ui';
import { messagePreview } from '../../../../../lib/alerts/preview';
import { fetchAlertRecipients, fetchLatestAlert } from '../../../../../lib/alerts/reads';
import { fetchPeople } from '../../../../../lib/sources/reads';
import type { AppSupabase } from '../../../../../lib/supabase/server';
import type { WorkspaceSummary } from '../../../../../lib/workspaces/access';
import type { ProjectSummary } from '../../../../../lib/workspaces/projects';
import { LocalTime } from '../../../shell/local-time';

const Words = ({ item }: { item: MessageItem }) => (
  <>
    {item.text}
    {item.ask ? (
      <>
        {' '}
        <b>{item.ask}</b>
      </>
    ) : null}
  </>
);

/**
 * How an alert reads in Slack and in an email (F7-06): the workspace's latest one, or the sample until
 * there is one. Both come from the same content as the messages themselves.
 */
export async function previewTab({
  supabase,
  workspace,
  projects,
}: {
  supabase: AppSupabase;
  workspace: WorkspaceSummary;
  projects: readonly ProjectSummary[];
}) {
  const [latest, lists, people] = await Promise.all([
    fetchLatestAlert(
      supabase,
      workspace.id,
      projects.map(({ id }) => id),
    ),
    fetchAlertRecipients(supabase, workspace.id),
    fetchPeople(supabase, workspace.id),
  ]);
  const { own, message } = messagePreview(
    latest,
    { id: workspace.id, agency: workspace.type === 'agency' },
    new Map(projects.map(({ id, name }) => [id, name])),
  );
  const names = new Map(people.map((person) => [person.user_id, person.name]));
  const to = (own && latest?.project_id ? (lists.get(latest.project_id) ?? []) : []).flatMap(
    (id) => names.get(id) ?? [],
  );
  const item = message.items[0]!;
  return (
    <>
      <p className="mb12">
        {own
          ? 'Your latest alert, as each channel shows it.'
          : 'An example with made-up numbers: no rule has found anything here yet.'}
      </p>
      <div className="grid g2">
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Slack</h3>
              <p>Posted by our Slack app</p>
            </div>
          </div>
          <div className="slack">
            <span className="ap">
              <Logo size={22} />
            </span>
            <div>
              <b>{PRODUCT.name}</b>{' '}
              <small>
                APP
                {own && latest ? (
                  <>
                    {' '}
                    · <LocalTime iso={latest.opened_at} />
                  </>
                ) : null}
              </small>
              <p className="mt8">
                <b>{item.head}</b>
                <br />
                <Words item={item} />
              </p>
              <p className="mt8 go">{item.links.map((link) => link.label).join(' · ')}</p>
              <p className="mt8">
                <small>{message.basis ? `${message.basis} ` : null}Manage alerts</small>
              </p>
            </div>
          </div>
        </section>
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Email</h3>
              <p>Sent through Resend from our domain</p>
            </div>
          </div>
          <div className="mail">
            <p className="small muted">
              From: {PRODUCT.name} alerts · To:{' '}
              {to.length > 0 ? to.join(', ') : 'everybody on the project’s list'}
            </p>
            <p className="strong mt8">{message.subject}</p>
            <hr />
            <p className="strong">{item.head}</p>
            <p>
              <Words item={item} />
            </p>
            <p className="row mt12">
              {item.links.map((link, index) => (
                <span key={link.label} className={index === 0 ? 'btn sm pri still' : 'small strong'}>
                  {link.label}
                </span>
              ))}
            </p>
            <p className="small muted mt12">
              {message.basis ? `${message.basis} ` : null}Manage alerts in your workspace.
            </p>
          </div>
        </section>
      </div>
    </>
  );
}
