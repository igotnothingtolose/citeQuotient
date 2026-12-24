import { ALERT_RULE_LABELS, SWITCHED_RULES, workspaceTimeZone, type SwitchedRule } from '@cq/core';
import { alertsHref } from '../../../../../lib/alerts/address';
import {
  fetchAlertRecipients,
  fetchAlertSettings,
  fetchLastJudged,
  fetchLastSent,
  fetchMyTimeZone,
  fetchSlackConnection,
} from '../../../../../lib/alerts/reads';
import {
  QUIET_CHOICES,
  RULE_TEXTS,
  channelWords,
  lastSentWords,
  sovReadiness,
} from '../../../../../lib/alerts/rules';
import { slackApp } from '../../../../../lib/alerts/slack';
import { outcomeWords, type SlackOutcome } from '../../../../../lib/alerts/slack-words';
import type { SessionUser } from '../../../../../lib/auth/session';
import { zoneWords } from '../../../../../lib/reports/time-zones';
import { fetchPeople } from '../../../../../lib/sources/reads';
import type { AppSupabase } from '../../../../../lib/supabase/server';
import type { WorkspaceSummary } from '../../../../../lib/workspaces/access';
import type { ProjectSummary } from '../../../../../lib/workspaces/projects';
import { canManageTeam } from '../../../../../lib/workspaces/roles';
import { alertSettingsAction } from '../../../actions';
import { ActionButton } from '../../../shell/action-button';
import { Icon } from '../../../shell/icons';
import { LocalTime } from '../../../shell/local-time';
import { Empty, Notice } from '../../../shell/parts';
import { ClockSelect, EmailSwitch, ProjectSelect, QuietHoursSelect, RuleSwitch, type Ids } from './settings';
import { SlackCard, SlackTrouble } from './slack-card';
import { SlackSelect } from './slack-select';

/** Everybody in the workspace whom a person may put on a list: all of them, or themself alone (S14-15). */
async function listable(
  supabase: AppSupabase,
  workspaceId: string,
  user: SessionUser,
  canManage: boolean,
): Promise<{ readonly id: string; readonly name: string; readonly email: string }[]> {
  if (!canManage) return [{ id: user.id, name: user.name ?? user.email, email: user.email }];
  const { data, error } = await supabase.rpc('list_workspace_members', { p_workspace_id: workspaceId });
  if (error) throw new Error(`Could not read the team: ${error.message}`);
  return data
    .filter((member) => member.status === 'active')
    .map((member) => ({
      id: member.user_id,
      name: member.full_name ?? member.email,
      email: member.full_name ? member.email : '',
    }));
}

/**
 * How one project is watched (section 4.5; F7-07, F7-08): each rule with its state and the last alert
 * sent, who is told and where, and when they are left in peace.
 */
export async function rulesTab({
  supabase,
  user,
  workspace,
  projects,
  asked,
  slack: outcome,
  now,
}: {
  supabase: AppSupabase;
  user: SessionUser;
  workspace: WorkspaceSummary;
  projects: readonly ProjectSummary[];
  /** The project the address names; the first one without. */
  asked: string | null;
  /** What came of connecting Slack or giving it up, for somebody who comes from there. */
  slack: SlackOutcome | null;
  now: Date;
}) {
  const project = projects.find(({ id }) => id === asked) ?? projects[0];
  if (!project)
    return (
      <div className="card">
        <Empty title="No projects yet">Each project has its own rules, from the day it is set up.</Empty>
      </div>
    );
  const canManage = canManageTeam(workspace.role);
  const app = slackApp();
  const [allSettings, lists, people, members, slack, judged, myZone, ...sent] = await Promise.all([
    fetchAlertSettings(supabase, workspace.id),
    fetchAlertRecipients(supabase, workspace.id),
    fetchPeople(supabase, workspace.id),
    listable(supabase, workspace.id, user, canManage),
    fetchSlackConnection(supabase, workspace.id),
    fetchLastJudged(supabase, project.id),
    fetchMyTimeZone(supabase, workspace.id, user.id),
    ...SWITCHED_RULES.map((rule) => fetchLastSent(supabase, project.id, rule)),
  ] as const);
  const settings = allSettings.get(project.id);
  if (!settings) throw new Error('This project has no alert settings');
  const listed = lists.get(project.id) ?? [];
  const others = people
    .filter((person) => listed.includes(person.user_id) && person.user_id !== user.id)
    .map((person) => person.name);
  const readiness = sovReadiness(judged);
  const learning = settings.sov_drop && readiness.learning !== null;
  const clock = workspaceTimeZone(workspace.billingCountry, project.market);
  const muted =
    settings.muted_until !== null && Date.parse(settings.muted_until) > now.getTime()
      ? settings.muted_until
      : null;
  const connected = slack !== null && slack.lost_at === null;
  const channel =
    settings.slack_channel_id === null
      ? null
      : { id: settings.slack_channel_id, name: settings.slack_channel_name ?? settings.slack_channel_id };
  const went = outcomeWords(outcome, connected);
  const ids: Ids = { workspaceId: workspace.id, projectId: project.id };
  const mute = { ...ids, intent: 'mute' };
  const address = (id: string) => alertsHref(`/w/${workspace.id}`, { tab: 'rules', project: id });

  const state = (rule: SwitchedRule) => (
    <>
      <RuleSwitch
        // Another project's switch is another control, with nothing said yet.
        key={project.id}
        ids={ids}
        rule={rule}
        label={ALERT_RULE_LABELS[rule]}
        on={settings[rule]}
        canChange={canManage}
      >
        {rule === 'sov_drop' && learning ? <span className="pill p-dash">Learning</span> : null}
      </RuleSwitch>
      {rule === 'sov_drop' && settings.sov_drop ? (
        <p className="small muted">{readiness.learning ?? readiness.note}</p>
      ) : null}
    </>
  );

  return (
    <>
      <div className="filters">
        <ProjectSelect
          projects={projects.map(({ id, name }) => ({ name, href: address(id) }))}
          current={address(project.id)}
        />
        {canManage && !muted ? (
          <ActionButton
            key={project.id}
            action={alertSettingsAction}
            fields={{ ...mute, on: 'on' }}
            label="Mute for 7 days"
            className="btn sm ghost"
          />
        ) : null}
      </div>
      {went ? (
        <Notice tone={went.tone} icon={went.tone === 'acc' ? 'check' : went.tone}>
          {went.words}
        </Notice>
      ) : null}
      <SlackTrouble
        ids={ids}
        connection={slack}
        channel={channel}
        failure={settings.slack_failure}
        project={project.name}
        canConnect={canManage && app !== null}
        canManage={canManage}
      />
      {muted ? (
        <Notice
          tone="info"
          icon="clock"
          action={
            canManage ? (
              <ActionButton
                action={alertSettingsAction}
                fields={{ ...mute, on: '' }}
                label="Unmute"
                className="btn sm"
              />
            ) : undefined
          }
        >
          <b>
            {project.name} is muted until <LocalTime iso={muted} />.
          </b>{' '}
          What its rules find waits in the inbox, and nobody is told.
        </Notice>
      ) : null}
      {project.status === 'paused' ? (
        <Notice tone="info" icon="info">
          <b>{project.name} is paused.</b> No check runs, so there is nothing for its rules to look at.
        </Notice>
      ) : null}
      {listed.length === 0 && channel === null ? (
        <Notice tone="warn" icon="warn">
          <b>Nobody is told about {project.name}’s alerts.</b> They wait in the inbox. Choose who gets them
          below.
        </Notice>
      ) : null}
      <section className="card">
        <div className="card-h">
          <div className="t">
            <h3>Rules</h3>
            <p>Thresholds are fixed and sharpen as the weekly checks measure each engine’s noise.</p>
          </div>
        </div>
        <div className="scroll">
          <table className="tbl alert-rules">
            <thead>
              <tr>
                <th>Rule</th>
                <th>State</th>
                <th>Last alert</th>
              </tr>
            </thead>
            <tbody>
              {SWITCHED_RULES.map((rule, index) => (
                <tr key={rule}>
                  <td>
                    <b>{ALERT_RULE_LABELS[rule]}</b>
                    <br />
                    <span className="small muted">{RULE_TEXTS[rule]}</span>
                  </td>
                  <td>{state(rule)}</td>
                  <td className="small">{lastSentWords(sent[index] ?? null, now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted mt12">
          What any rule finds{' '}
          {channelWords(
            channel && { channel: channel.name, works: connected && settings.slack_failure === null },
            listed.length,
          )}
          .
          {learning
            ? ' Share-of-voice alerts are off for a project’s first 4 weeks, and until the checks have measured each engine’s normal swing. New-rival and wrong-fact alerts work from day one; a name can only be called new once 4 weeks went without it.'
            : null}
        </p>
      </section>
      <div className="grid g2 mt16">
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Channels</h3>
            </div>
          </div>
          <div className="lbl mb8 row" style={{ gap: 6 }}>
            <Icon name="mail" size={15} /> Email
          </div>
          {members.map((person) => (
            <EmailSwitch
              key={`${project.id} ${person.id}`}
              ids={ids}
              person={person}
              on={listed.includes(person.id)}
            />
          ))}
          {canManage ? null : (
            <p className="small muted mt8">
              {others.length > 0 ? `Also on the list: ${others.join(', ')}. ` : null}
              The Owner and the Admins choose who else gets them.
            </p>
          )}
          <div className="lbl mt16 mb8 row" style={{ gap: 6 }}>
            <Icon name="hash" size={15} /> Slack
          </div>
          {slack ? (
            <>
              <SlackSelect
                ids={ids}
                current={channel}
                canChange={canManage}
                channelsHref={
                  canManage && connected ? `/api/workspaces/${workspace.id}/slack/channels` : null
                }
              />
              <p className="small muted mt8">
                {connected
                  ? `Through our Slack app, connected to ${slack.team_name} Slack. If access is revoked, alerts fall back to email.`
                  : 'Slack no longer lets our app in, so alerts go by email.'}
              </p>
            </>
          ) : (
            <p className="small muted">
              Off. A project’s alerts can go to a Slack channel too, once Slack is connected below.
            </p>
          )}
        </section>
        <section className="card">
          <div className="card-h">
            <div className="t">
              <h3>Quiet hours</h3>
              <p>Alerts that land in quiet hours wait until 9:00 in each recipient’s time zone.</p>
            </div>
          </div>
          <QuietHoursSelect
            key={project.id}
            ids={ids}
            choices={QUIET_CHOICES}
            from={settings.quiet_from}
            canChange={canManage}
          />
          <div className="mt12">
            <ClockSelect workspaceId={workspace.id} zone={myZone ?? clock} />
          </div>
          <p className="small muted mt12">
            Your time zone holds for every project here. {channel ? 'Slack and people' : 'People'} who have
            not set theirs go by {zoneWords(clock, now)}.
          </p>
          <p className="small muted mt8">
            The same alert doesn’t repeat within 7 days unless it gets worse.
            {workspace.type === 'agency'
              ? ' Several clients’ alerts from one check go out as one digest.'
              : null}
          </p>
        </section>
      </div>
      <SlackCard
        ids={ids}
        connection={slack}
        by={people.find((person) => person.user_id === slack?.connected_by)?.name ?? null}
        channels={[...new Set(projects.flatMap(({ id }) => allSettings.get(id)?.slack_channel_name ?? []))]}
        alone={projects.flatMap(({ id, name }) =>
          allSettings.get(id)?.slack_channel_id && !lists.has(id) ? [name] : [],
        )}
        ready={app !== null}
        canManage={canManage}
      />
    </>
  );
}
