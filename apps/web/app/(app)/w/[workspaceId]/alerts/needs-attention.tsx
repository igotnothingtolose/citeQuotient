import Link from 'next/link';
import { alertsHref } from '../../../../../lib/alerts/address';
import { attentionLine } from '../../../../../lib/alerts/inbox';
import type { InboxAlert } from '../../../../../lib/alerts/reads';
import { Empty } from '../../../shell/parts';

/**
 * "Needs attention" on the all-clients screen (S08-09): the newest alerts that are still open, each one
 * leading to the inbox. While alerts are off for everybody, nobody can say that all is clear.
 */
export function NeedsAttention({
  workspaceId,
  projects,
  alerts,
  open,
  on,
}: {
  workspaceId: string;
  projects: readonly { readonly id: string; readonly name: string }[];
  /** The newest of them. */
  alerts: readonly InboxAlert[];
  /** How many there are. */
  open: number;
  on: boolean;
}) {
  const inbox = alertsHref(`/w/${workspaceId}`);
  const names = new Map(projects.map((project) => [project.id, project.name]));
  let content;
  if (alerts.length > 0)
    content = (
      <>
        {alerts
          .map((alert) => attentionLine(alert, workspaceId, names))
          .map((line) => (
            <Link key={line.id} href={inbox} className="kcard">
              <b>{line.title}</b>
              <span className="small muted">{line.text}</span>
            </Link>
          ))}
        {open > alerts.length ? (
          <p className="small mt12">
            <Link href={inbox}>See all {open} in the inbox</Link>
          </p>
        ) : null}
      </>
    );
  else if (on) content = <Empty title="All clear">No open alerts.</Empty>;
  else
    content = (
      <Empty title="Alerts are not on yet">
        The rules already look at every check. What they find shows here once alerts are on.
      </Empty>
    );
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>Needs attention</h3>
          <p>Open alerts across clients</p>
        </div>
      </div>
      {content}
    </section>
  );
}
