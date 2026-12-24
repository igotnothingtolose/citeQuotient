import { listWords } from '@cq/audit';
import { failureWords } from '@cq/slack';
import type { SlackConnection } from '../../../../../lib/alerts/reads';
import { formatDate } from '../../../../../lib/format';
import { WORKSPACE_MESSAGES } from '../../../../../lib/workspaces/messages';
import { alertSettingsAction, connectSlackAction, disconnectSlackAction } from '../../../actions';
import { ActionButton } from '../../../shell/action-button';
import { ConfirmButton } from '../../../shell/dialog';
import { Icon } from '../../../shell/icons';
import { Notice } from '../../../shell/parts';
import type { Ids } from './settings';
import type { Channel } from './slack-select';

/** Somebody who may connect Slack is sent there, and comes back to these settings. */
const ConnectSlack = ({ ids, label, className }: { ids: Ids; label: string; className: string }) => (
  <ActionButton
    action={connectSlackAction}
    fields={{ ...ids }}
    label={label}
    busy="Opening Slack…"
    className={className}
  />
);

/** Why alerts come by email although a channel was chosen (section 4.4), and what puts it right. */
export function SlackTrouble({
  ids,
  connection,
  channel,
  failure,
  project,
  canConnect,
  canManage,
}: {
  ids: Ids;
  connection: SlackConnection | null;
  /** The project's channel, and Slack's word for why it took no message. */
  channel: Channel | null;
  failure: string | null;
  project: string;
  canConnect: boolean;
  canManage: boolean;
}) {
  if (connection?.lost_at)
    return (
      <Notice
        tone="warn"
        icon="warn"
        action={
          canConnect ? <ConnectSlack ids={ids} label="Connect Slack again" className="btn sm" /> : undefined
        }
      >
        <b>Slack takes no alerts: {failureWords(connection.lost_reason ?? '')}.</b> They come by email until
        Slack is connected again.
      </Notice>
    );
  if (!channel || failure === null) return null;
  return (
    <Notice
      tone="warn"
      icon="warn"
      action={
        canManage ? (
          <ActionButton
            action={alertSettingsAction}
            fields={{ ...ids, intent: 'channel', channel: channel.id, name: channel.name }}
            label={`Try #${channel.name} again`}
            className="btn sm"
          />
        ) : undefined
      }
    >
      <b>
        Slack took no alert in #{channel.name}: {failureWords(failure)}.
      </b>{' '}
      {project}’s alerts come by email until another channel is chosen.
    </Notice>
  );
}

/**
 * The Slack of the workspace (section 4.4; F7-06, SP-30): connected once for all its projects, by the Owner
 * or an Admin. The prototype has this card on the Integrations page, which Phase 1 leaves out (S03-21).
 */
export function SlackCard({
  ids,
  connection,
  by,
  channels,
  alone,
  ready,
  canManage,
}: {
  ids: Ids;
  connection: SlackConnection | null;
  /** Who connected it, while they are in the workspace. */
  by: string | null;
  /** The channels that projects use, by name. */
  channels: readonly string[];
  /** The projects that nobody gets emails about. */
  alone: readonly string[];
  /** Whether our Slack app is set up here. */
  ready: boolean;
  canManage: boolean;
}) {
  return (
    <section className="card mt16">
      <div className="card-h">
        <div className="t">
          <h3 className="row" style={{ gap: 6 }}>
            <Icon name="hash" /> Slack
          </h3>
          <p>
            {!connection
              ? 'Not connected'
              : connection.lost_at
                ? `No longer connected to the ${connection.team_name} Slack workspace`
                : `Connected to the ${connection.team_name} Slack workspace through our Slack app`}
          </p>
        </div>
      </div>
      {connection ? (
        <>
          <dl className="kv">
            <dt>Channels in use</dt>
            <dd>{channels.length === 0 ? 'None yet' : channels.map((name) => `#${name}`).join(', ')}</dd>
            <dt>Connected</dt>
            <dd>
              {formatDate(connection.connected_at)}
              {by ? ` by ${by}` : ''}
            </dd>
            {connection.lost_at ? (
              <>
                <dt>Lost</dt>
                <dd>
                  {formatDate(connection.lost_at)}: {failureWords(connection.lost_reason ?? '')}
                </dd>
              </>
            ) : (
              <>
                <dt>Token</dt>
                <dd>Stored encrypted; revocable from Slack too</dd>
              </>
            )}
          </dl>
          {canManage ? (
            <div className="row mt16">
              {connection.lost_at && ready ? (
                <ConnectSlack ids={ids} label="Connect Slack again" className="btn pri" />
              ) : null}
              <ConfirmButton
                action={disconnectSlackAction}
                fields={{ ...ids }}
                label="Disconnect"
                className="btn danger"
                title="Disconnect Slack?"
                text={
                  <p>
                    {connection.lost_at
                      ? 'We forget the connection'
                      : `Our access to ${connection.team_name} Slack ends`}
                    , and alerts go by email to the people on each project’s list.
                    {alone.length > 0
                      ? ` Nobody is on the list of ${listWords(alone)}: alerts there will wait in the inbox.`
                      : null}
                  </p>
                }
                confirm="Disconnect"
                danger
              />
            </div>
          ) : null}
          <p className="small muted mt8">
            If access is revoked, alerts fall back to email and{' '}
            {canManage ? 'you’re' : 'the Owner and the Admins are'} told.
          </p>
        </>
      ) : (
        <>
          <p className="small">
            Connect it once, then pick a channel per project for alerts. The app asks only to post and to list
            your channels: it cannot read messages.
          </p>
          <div className="mt16">
            {!ready ? (
              <p className="small muted">{WORKSPACE_MESSAGES.slackNotSetUp}</p>
            ) : canManage ? (
              <ConnectSlack ids={ids} label="Connect Slack" className="btn pri" />
            ) : (
              <p className="small muted">The Owner and the Admins connect it.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
