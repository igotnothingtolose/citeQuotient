import {
  AUDIT_COST_TOLERANCE,
  AUDIT_QUESTIONS,
  AUDIT_TIME_LIMIT_MINUTES,
  EXTRACTION_BUDGET_MICROS,
  FAILURE_RATE_ALERT,
  FAILURE_RATE_MIN_FINISHED,
  FAILURE_RATE_WINDOW_HOURS,
  MONITOR_EVERY_SECONDS,
  PLANNED_ANSWER_MICROS,
  PLANNED_TASK_MICROS,
  QUEUE_DELAY_ALERT_SECONDS,
  WEEKS_PER_MONTH,
  countOf,
  formatMicros,
  formatPercent,
} from '@cq/core';
import { Logo, PRODUCT } from '@cq/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { fetchAlertSwitch } from '../../lib/admin/alerts';
import { AUDITS_LISTED, fetchAuditLog, type AuditLine, type AuditLog } from '../../lib/admin/audits';
import { fetchBillingAccounts, fetchBillingSettings, pricedCurrencies } from '../../lib/admin/billing';
import { fetchBooks } from '../../lib/admin/books';
import { fetchFigures, type MonthSpend } from '../../lib/admin/figures';
import { fetchGlobalNames, type GlobalNameGroup } from '../../lib/admin/ignored';
import {
  ALERT_LABELS,
  DEAD_LETTER_STATES,
  PAUSE_ALERTS,
  deadLettersByQueue,
  fetchOpsView,
  formatAge,
  formatRate,
  isPlatformAdmin,
  type DeadLetter,
  type OpsAlert,
  type OpsView,
  type Pause,
  type SnapshotHealth,
} from '../../lib/admin/ops';
import { fetchAdminPayments } from '../../lib/admin/payments';
import { DAILY_CHECK_WORDS, fetchTrackingVolume, type VolumeView } from '../../lib/admin/volume';
import { customLimitsLine, fetchAdminWorkspaces, type AdminWorkspace } from '../../lib/admin/workspaces';
import { auditCost } from '../../lib/audits/cost';
import { requireConsentedUser } from '../../lib/auth/session';
import { formatDate, formatDateTime } from '../../lib/format';
import type { PlanRow, WorkspaceType } from '../../lib/supabase/database';
import { createClient } from '../../lib/supabase/server';
import { countryName, countryOptions } from '../../lib/workspaces/countries';
import {
  fetchPlans,
  planLabel,
  planPeriodWords,
  usageLine,
  type PlanUsage,
} from '../../lib/workspaces/plans';
import { ConfirmButton } from '../(app)/shell/dialog';
import { Icon } from '../(app)/shell/icons';
import { Empty, Notice, PageHead } from '../(app)/shell/parts';
import '../(app)/shell.css';
import { clientAlertsAction, deadLetterAction, resolveAlertAction, resumeSubmissionsAction } from './actions';
import './admin.css';
import { Currencies, Gstins, TakingPayment } from './billing-cards';
import { Books } from './books-card';
import { Card, Stat } from './cards';
import { AccountCosts, BusinessTiles, PaymentFees, ProviderCodes } from './figures';
import { GlobalNames } from './ignored-names';
import { Payments } from './payments-card';
import { ExtendDialog, PilotForm, PlanDialog, type PlanChoice } from './workspace-forms';

export const metadata: Metadata = { title: 'Internal console' };

const MINUTES = MONITOR_EVERY_SECONDS / 60;
/** The part of a dead letter's job data the page prints; the rest is cut. */
const DATA_SHOWN = 4000;

/** A count from the snapshot; a dash when the snapshot does not say. */
function Count({ value, warn = false }: { value: number | null; warn?: boolean }) {
  if (value === null) return <span className="muted">—</span>;
  return warn && value > 0 ? <b className="warnnum">{value}</b> : <>{value}</>;
}

function PauseBanner({ pause }: { pause: Pause }) {
  const what = pause.code === 40207 ? 'refused this server’s IP address' : 'refused tasks for lack of funds';
  return (
    <Notice
      tone="bad"
      icon="warn"
      action={
        <ConfirmButton
          action={resumeSubmissionsAction}
          fields={{}}
          label="Resume submissions"
          className="btn sm"
          title="Resume submissions?"
          text={
            pause.code === 40207
              ? 'Do this once the IP allow-list in DataForSEO is fixed. The workers start posting tasks again within a minute; if DataForSEO still refuses them, submissions pause again.'
              : 'Do this once the DataForSEO balance is topped up. The workers start posting tasks again within a minute; if the balance is still too low, submissions pause again.'
          }
          confirm="Resume"
        />
      }
    >
      <b>New submissions are paused.</b> DataForSEO {what}
      {pause.code ? ` (${pause.code})` : ''} at {formatDateTime(pause.since)}. Tasks already posted are still
      collected, and new audits wait.
      {pause.message ? <span className="small"> DataForSEO said: “{pause.message}”</span> : null}
    </Notice>
  );
}

function Stats({ view, snapshot }: { view: OpsView; snapshot: SnapshotHealth | null }) {
  const waiting = view.deadLetters.filter((letter) => letter.state === 'dead').length;
  return (
    <div className="statgrid">
      <Stat
        k="DataForSEO balance"
        v={
          snapshot && snapshot.balanceMicros !== null ? (
            formatMicros(snapshot.balanceMicros)
          ) : (
            <span className="muted">Not read</span>
          )
        }
        d={
          !snapshot
            ? 'No snapshot yet'
            : snapshot.balanceMicros === null
              ? 'No DataForSEO login on the worker, or no answer'
              : `Read every ${MINUTES} minutes`
        }
      />
      <Stat
        k="Spend today"
        v={snapshot ? formatMicros(snapshot.dailySpendMicros) : <span className="muted">Not known</span>}
        d={
          !snapshot
            ? 'No snapshot yet'
            : snapshot.dailyBudgetMicros === null
              ? 'Since 00:00 UTC · no daily budget set'
              : `Since 00:00 UTC · budget ${formatMicros(snapshot.dailyBudgetMicros)}`
        }
      />
      <Stat
        k="Dead letters"
        v={`${waiting}${view.moreDeadLetters ? '+' : ''}`}
        d={waiting === 0 ? 'None waiting for a decision' : 'Waiting for a decision'}
      />
      <Stat
        k="Open alerts"
        v={view.openAlerts.length}
        d={view.openAlerts.length === 0 ? 'All clear' : 'Also sent to Sentry'}
      />
    </div>
  );
}

function Engines({ snapshot }: { snapshot: SnapshotHealth }) {
  return (
    <Card
      title={`Engines, last ${FAILURE_RATE_WINDOW_HOURS} hours`}
      sub={`An engine alerts at a ${Math.round(FAILURE_RATE_ALERT * 100)}% failure rate once ${FAILURE_RATE_MIN_FINISHED} of its tasks have ended. Alerts come to us, never to customers.`}
    >
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Engine</th>
              <th className="r">Tasks ended</th>
              <th className="r">Failed</th>
              <th className="r">Failure rate</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.engines.map((engine) => (
              <tr key={engine.engine}>
                <td>
                  <b>{engine.label}</b>
                </td>
                <td className="r num">{engine.finished}</td>
                <td className="r num">{engine.failed}</td>
                <td className="r num">
                  {engine.rate === null ? (
                    <span className="muted">No tasks ended</span>
                  ) : engine.alarming ? (
                    <b className="warnnum">{formatRate(engine.rate)}</b>
                  ) : (
                    <>
                      {formatRate(engine.rate)}
                      {engine.tooFew ? <span className="small muted"> · too few to alert</span> : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Spend({ snapshot, month }: { snapshot: SnapshotHealth; month: MonthSpend }) {
  return (
    <Card title="Data spend" sub="Daily spend check across DataForSEO and the model API">
      <dl className="kv">
        <dt>DataForSEO balance</dt>
        <dd>
          {snapshot.balanceMicros === null ? (
            <span className="muted">Not read</span>
          ) : (
            <b>{formatMicros(snapshot.balanceMicros)}</b>
          )}
        </dd>
        <dt>Spend today</dt>
        <dd>{formatMicros(snapshot.dailySpendMicros)}</dd>
        <dt>Daily budget</dt>
        <dd>
          {snapshot.dailyBudgetMicros === null ? (
            <span className="muted">Not set</span>
          ) : (
            formatMicros(snapshot.dailyBudgetMicros)
          )}
        </dd>
        <dt>DataForSEO, this month</dt>
        <dd>{month.data}</dd>
        <dt>Model API, this month</dt>
        <dd>{month.models}</dd>
      </dl>
      <p className="small muted mt12">
        {month.shared ? `${month.shared} ` : ''}Today counts DataForSEO’s tasks, page reads and screenshots
        and the model calls since 00:00 UTC, at the prices the providers returned.
      </p>
    </Card>
  );
}

function Queues({ snapshot, view }: { snapshot: SnapshotHealth; view: OpsView }) {
  const dead = deadLettersByQueue(view.deadLetters);
  return (
    <Card
      title="Queues"
      sub={`Jobs that keep failing land in the dead-letter queue. A queue alerts when its oldest job has waited ${QUEUE_DELAY_ALERT_SECONDS / 60} minutes.`}
    >
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Queue</th>
              <th className="r">Waiting</th>
              <th className="r">Active</th>
              <th className="r">Delayed</th>
              <th className="r">Oldest waiting</th>
              <th className="r">Dead letters</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.queues.map((queue) => (
              <tr key={queue.name}>
                <td>
                  <span className="mono">{queue.name}</span>
                  {queue.processed ? null : (
                    <>
                      {' '}
                      <span className="tag b small">no worker yet</span>
                    </>
                  )}
                </td>
                <td className="r num">
                  <Count value={queue.waiting} />
                </td>
                <td className="r num">
                  <Count value={queue.active} />
                </td>
                <td className="r num">
                  <Count value={queue.delayed} />
                </td>
                <td className="r num">
                  {queue.slow ? (
                    <b className="warnnum">{formatAge(queue.oldestWaitingSeconds)}</b>
                  ) : (
                    formatAge(queue.oldestWaitingSeconds)
                  )}
                </td>
                <td className="r num">
                  <Count value={dead.get(queue.name) ?? 0} warn />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function JobData({ letter }: { letter: DeadLetter }) {
  const data = JSON.stringify(letter.data, null, 2);
  return (
    <details>
      <summary className="small">Inspect</summary>
      <p className="small mt8">
        <b>Error:</b> {letter.error}
      </p>
      <pre className="mono">{data.length > DATA_SHOWN ? `${data.slice(0, DATA_SHOWN)}\n… (cut)` : data}</pre>
    </details>
  );
}

function DeadLetters({ view }: { view: OpsView }) {
  if (view.deadLetters.length === 0 && view.settledDeadLetters.length === 0) {
    return (
      <Card title="Dead letters">
        <Empty title="No dead letters">
          A job that fails all its attempts shows here with its data and error, to retry or discard.
        </Empty>
      </Card>
    );
  }
  return (
    <Card
      title="Dead letters"
      sub={`Jobs that failed every attempt. Inspect one, then retry it with fresh attempts or discard it; the worker applies your decision within ${MINUTES} minutes.`}
    >
      {view.moreDeadLetters ? (
        <p className="small muted mb8">Showing the latest {view.deadLetters.length}; more are waiting.</p>
      ) : null}
      <div className="scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Failed</th>
              <th>Job</th>
              <th className="r">Attempts</th>
              <th>Error</th>
              <th>
                <span className="sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {view.deadLetters.map((letter) => (
              <tr key={letter.id}>
                <td className="small">{formatDateTime(letter.failed_at)}</td>
                <td>
                  <span className="mono">
                    {letter.queue} · {letter.job_name}
                  </span>
                  <br />
                  <span className="small muted mono">{letter.job_id}</span>
                </td>
                <td className="r num">{letter.attempts}</td>
                <td className="small">
                  {letter.error.length > 160 ? `${letter.error.slice(0, 160)}…` : letter.error}
                  <JobData letter={letter} />
                </td>
                <td>
                  {letter.state === 'dead' ? (
                    <div className="row nowrap">
                      <ConfirmButton
                        action={deadLetterAction}
                        fields={{ id: letter.id, action: 'retry' }}
                        label="Retry"
                        className="btn sm"
                        title="Retry this job?"
                        text={`The ${letter.job_name} job goes back on the ${letter.queue} queue with fresh attempts, within ${MINUTES} minutes.`}
                        confirm="Retry"
                      />
                      <ConfirmButton
                        action={deadLetterAction}
                        fields={{ id: letter.id, action: 'discard' }}
                        label="Discard"
                        title="Discard this job?"
                        text={`The ${letter.job_name} job is removed from the ${letter.queue} queue within ${MINUTES} minutes and never runs again. Its record stays here.`}
                        confirm="Discard"
                        danger
                      />
                    </div>
                  ) : (
                    <span className="tag warn">
                      {DEAD_LETTER_STATES[letter.state]}
                      {letter.requested_at ? ` ${formatDateTime(letter.requested_at)}` : ''}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {view.settledDeadLetters.map((letter) => (
              <tr key={letter.id} className="dim">
                <td className="small">{formatDateTime(letter.failed_at)}</td>
                <td>
                  <span className="mono">
                    {letter.queue} · {letter.job_name}
                  </span>
                </td>
                <td className="r num">{letter.attempts}</td>
                <td className="small">
                  {letter.error.length > 160 ? `${letter.error.slice(0, 160)}…` : letter.error}
                </td>
                <td className="small">
                  {DEAD_LETTER_STATES[letter.state]}
                  {letter.resolved_at ? ` ${formatDateTime(letter.resolved_at)}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Alerts({ view }: { view: OpsView }) {
  return (
    <Card
      title="Alerts"
      sub="Balance, failure rate per engine, queue delay, daily spend and DataForSEO refusals. Each new alert is also a new Sentry issue."
    >
      {view.openAlerts.length === 0 ? (
        <p className="small muted">No open alerts.</p>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Alert</th>
                <th>What happened</th>
                <th>Raised</th>
                <th className="r">Seen</th>
                <th>
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {view.openAlerts.map((alert) => (
                <tr key={alert.id}>
                  <td>
                    <span className="tag warn">{ALERT_LABELS[alert.kind]}</span>
                    {alert.subject ? <span className="small mono"> {alert.subject}</span> : null}
                  </td>
                  <td className="small">{alert.message}</td>
                  <td className="small">{formatDateTime(alert.raised_at)}</td>
                  <td className="r small">
                    {alert.times_seen === 1 ? 'once' : `${alert.times_seen} times`}
                    <br />
                    <span className="muted">last {formatDateTime(alert.last_seen_at)}</span>
                  </td>
                  <td>
                    {view.pause && PAUSE_ALERTS.has(alert.kind) ? (
                      <span className="small muted">Resolved by resuming</span>
                    ) : (
                      <ResolveButton alert={alert} />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view.resolvedAlerts.length > 0 ? (
        <details className="mt12">
          <summary className="small">Recently resolved ({view.resolvedAlerts.length})</summary>
          <div className="scroll">
            <table className="tbl">
              <tbody>
                {view.resolvedAlerts.map((alert) => (
                  <tr key={alert.id} className="dim">
                    <td>
                      {ALERT_LABELS[alert.kind]}
                      {alert.subject ? <span className="mono"> {alert.subject}</span> : null}
                    </td>
                    <td className="small">{alert.message}</td>
                    <td className="small">
                      Resolved {alert.resolved_at ? formatDateTime(alert.resolved_at) : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </Card>
  );
}

function ResolveButton({ alert }: { alert: OpsAlert }) {
  return (
    <ConfirmButton
      action={resolveAlertAction}
      fields={{ id: alert.id }}
      label="Resolve"
      title={`Resolve “${ALERT_LABELS[alert.kind]}”?`}
      text={`If the problem is still there, the workers raise it again within ${MINUTES} minutes, with a new Sentry issue.`}
      confirm="Resolve"
    />
  );
}

/**
 * Whether agencies are told about their clients (step 14; S14-20). It starts off: the founders read the
 * false-alarm replay first (section 7, the last acceptance criterion).
 */
function ClientAlerts({ since }: { since: string | null }) {
  const on = since !== null;
  return (
    <Card
      title="Client alerts"
      sub="Share-of-voice drops, new rivals and wrong facts, to every workspace by email and Slack. The rules look at every check either way, and what they made of it is kept."
      id="client-alerts"
    >
      <div className="row between">
        <p>
          {on ? (
            <>
              <b>On</b> since {formatDateTime(since)}.
            </>
          ) : (
            <>
              <b>Off.</b> Nobody is told anything, and the Alerts page says so.
            </>
          )}
        </p>
        <ConfirmButton
          action={clientAlertsAction}
          fields={{ on: on ? '' : 'on' }}
          label={on ? 'Turn off' : 'Turn on'}
          className="btn sm"
          title={on ? 'Turn client alerts off?' : 'Turn client alerts on?'}
          text={
            on
              ? 'What waits to go out does not go, and the next checks tell nobody. Alerts already in an inbox stay there.'
              : 'Do this once you have both read the false-alarm replay (pnpm alerts:replay). Every workspace is told from its projects’ next checks on, and never about the past.'
          }
          confirm={on ? 'Turn off' : 'Turn on'}
          danger={on}
        />
      </div>
    </Card>
  );
}

// Workspaces, pilots and plans (step 07 section 4.6) --------------------------------------------------

/** "Ends 30 Dec 2026", "Ended 2 Dec 2026", "Since 1 Dec 2026". */
function planDates(usage: PlanUsage): string {
  if (!usage.planId) return 'The Owner has not chosen one';
  if (usage.endsAt) return `${usage.ended ? 'Ended' : 'Ends'} ${formatDate(usage.endsAt)}`;
  return usage.startedAt ? `Since ${formatDate(usage.startedAt)}` : '';
}

/** "The trial ends on 30 Dec 2026." for the Extend dialog. */
function endingWords(usage: PlanUsage): string {
  const name =
    usage.kind === 'trial' ? 'trial' : usage.kind === 'pilot' ? 'pilot' : `${usage.planName ?? ''} plan`;
  if (!usage.endsAt) return `The ${name} has no end date.`;
  return usage.ended
    ? `The ${name} ended on ${formatDate(usage.endsAt)}. Tracking is paused; extending starts it again from today.`
    : `The ${name} ends on ${formatDate(usage.endsAt)}.`;
}

function WorkspaceLine({
  workspace,
  choices,
  now,
}: {
  workspace: AdminWorkspace;
  choices: readonly PlanChoice[];
  now: Date;
}) {
  const { usage } = workspace;
  const agency = workspace.type === 'agency';
  const own = customLimitsLine(workspace.customLimits);
  const daily = usage.limits.daily_prompts !== 0 || usage.used.daily_prompts > 0;
  return (
    <tr className={workspace.status === 'active' ? undefined : 'dim'}>
      <td>
        <b>{workspace.name}</b> <span className="tag">{agency ? 'Agency' : 'Brand'}</span>
        {workspace.status === 'deletion_scheduled' ? (
          <>
            {' '}
            <span className="tag warn">Deletion scheduled</span>
          </>
        ) : null}
        <br />
        <span className="small muted">
          {workspace.ownerEmail ?? 'No Owner'} · {countryName(workspace.billingCountry)} · created{' '}
          {formatDate(workspace.createdAt)}
        </span>
      </td>
      <td>
        {planLabel(usage, now)}
        {usage.whiteLabel ? (
          <>
            {' '}
            <span className="tag">White-label</span>
          </>
        ) : null}
        <br />
        <span className="small muted">{planDates(usage)}</span>
        {own ? (
          <>
            <br />
            <span className="small">{own}</span>
          </>
        ) : null}
      </td>
      {usage.planId ? (
        <>
          <td className="small">{usageLine('projects', usage, agency)}</td>
          <td className="small">
            {usageLine('prompts', usage, agency)}
            {daily ? (
              <>
                <br />
                {usageLine('daily_prompts', usage, agency)}
              </>
            ) : null}
          </td>
          <td className="small">
            {usageLine('audits', usage, agency)}
            {usage.periodStart ? (
              <>
                <br />
                <span className="muted">{planPeriodWords(usage)}</span>
              </>
            ) : null}
          </td>
        </>
      ) : (
        <td className="small muted" colSpan={3}>
          Nothing can be added until the workspace has a plan.
        </td>
      )}
      <td>
        <div className="row nowrap">
          <PlanDialog
            workspaceId={workspace.id}
            workspaceName={workspace.name}
            planId={usage.planId}
            plans={choices}
            customLimits={workspace.customLimits}
          />
          {usage.endsAt ? (
            <ExtendDialog
              workspaceId={workspace.id}
              workspaceName={workspace.name}
              ending={endingWords(usage)}
            />
          ) : null}
        </div>
      </td>
    </tr>
  );
}

function Workspaces({
  workspaces,
  plans,
  now,
}: {
  workspaces: readonly AdminWorkspace[];
  plans: readonly PlanRow[];
  now: Date;
}) {
  const choicesFor = (type: WorkspaceType): PlanChoice[] =>
    plans
      .filter((plan) => plan.audience === 'any' || plan.audience === type)
      .map((plan) => ({ id: plan.id, name: plan.name, days: plan.days }));
  const choices = { agency: choicesFor('agency'), brand: choicesFor('brand') };
  return (
    <Card
      id="workspaces"
      title="Workspaces"
      sub={`Newest first${workspaces.length >= 500 ? ', the latest 500' : ''}, with each plan and what the workspace uses of it. A changed plan or limit binds only what is added next: nothing that runs stops.`}
    >
      {workspaces.length === 0 ? (
        <Empty title="No workspaces yet">They appear here as people sign up.</Empty>
      ) : (
        <div className="scroll">
          <table className="tbl">
            <thead>
              <tr>
                <th>Workspace</th>
                <th>Plan</th>
                <th>Projects</th>
                <th>Prompts</th>
                <th>Audits</th>
                <th>
                  <span className="sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {workspaces.map((workspace) => (
                <WorkspaceLine
                  key={workspace.id}
                  workspace={workspace}
                  choices={choices[workspace.type]}
                  now={now}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// The planned tracking volume (step 08 section 7's cost check) -----------------------------------------

function Volume({ volume }: { volume: VolumeView }) {
  return (
    <Card
      id="volume"
      title="Tracking volume, planned"
      sub={`What the scheduler checks, and what it is planned to cost: ${formatMicros(PLANNED_ANSWER_MICROS)} an answer (DataForSEO’s ${formatMicros(PLANNED_TASK_MICROS)} and up to ${formatMicros(EXTRACTION_BUDGET_MICROS)} of extraction), ${WEEKS_PER_MONTH} weeks a month, weekly prompts 3 times on every engine and daily prompts once a day. What each account did cost is above.`}
    >
      {volume.lines.length === 0 ? (
        <Empty title="No active projects">They appear here once a workspace adds one.</Empty>
      ) : (
        <>
          <p className="small">
            <b>{volume.tracked}</b> {volume.tracked === 1 ? 'project' : 'projects'} tracked, weekly checks on{' '}
            <b>{volume.weekdays}</b> of 7 weekdays · <b>{volume.answers}</b> answers and <b>{volume.cost}</b>{' '}
            a month planned
          </p>
          <div className="scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Prompts</th>
                  <th>Checks</th>
                  <th className="r">Answers a month</th>
                  <th className="r">Planned a month</th>
                </tr>
              </thead>
              <tbody>
                {volume.lines.map((line) => {
                  const tracked = line.tracking && line.weeklyPrompts + line.dailyPrompts > 0;
                  return (
                    <tr key={line.projectId} className={tracked ? undefined : 'dim'}>
                      <td>
                        <b>{line.projectName}</b>
                        <br />
                        <span className="small muted">
                          {line.workspaceName} · {line.planName ?? 'no plan'}
                          {line.tracking ? '' : ', which does not track'}
                        </span>
                      </td>
                      <td className="small">
                        {line.weeklyPrompts} weekly
                        {line.dailyPrompts > 0 ? ` · ${line.dailyPrompts} daily` : ''}
                      </td>
                      <td className="small">
                        {line.weeklyCheck ?? <span className="muted">No weekly prompts</span>}
                        {line.dailyPrompts > 0 ? (
                          <>
                            <br />
                            Daily prompts {DAILY_CHECK_WORDS}
                          </>
                        ) : null}
                      </td>
                      {tracked ? (
                        <>
                          <td className="r num">
                            {line.answers}
                            {line.asSized ? (
                              <>
                                <br />
                                <span className="small muted">{line.asSized.answers} at 3 daily runs</span>
                              </>
                            ) : null}
                          </td>
                          <td className="r num">
                            {line.cost}
                            {line.asSized ? (
                              <>
                                <br />
                                <span className="small muted">{line.asSized.cost} at 3 daily runs</span>
                              </>
                            ) : null}
                          </td>
                        </>
                      ) : (
                        <td className="r small muted" colSpan={2}>
                          Not tracked
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

// Instant audits, timed and costed (step 10; Gate 1) ---------------------------------------------------

function AuditRow({ audit }: { audit: AuditLine }) {
  return (
    <tr className={audit.published ? undefined : 'dim'}>
      <td style={{ minWidth: 240 }}>
        <b>{audit.brand}</b> <span className="small">{audit.domain}</span>
        <br />
        <span className="small muted">
          {audit.workspace} · {formatDateTime(audit.at)}
        </span>
        <br />
        <span className="small muted">{audit.setting}</span>
      </td>
      <td className="small">
        {audit.took ? (
          <>
            <b className={audit.took.inTime ? 'num' : 'num warnnum'}>{audit.took.words}</b>
            <br />
          </>
        ) : null}
        {audit.state}
      </td>
      <td className="small" style={{ minWidth: 260 }}>
        {audit.answers ?? <span className="muted">None counted yet</span>}
        {audit.again > 0 ? `, ${audit.again} asked again` : ''}
        {audit.engines.length + audit.stages.length > 0 ? (
          <details>
            <summary>Engines and stages</summary>
            <ul>
              {audit.engines.map((engine) => (
                <li key={engine}>{engine}</li>
              ))}
            </ul>
            <p className="muted mt8">From the start: {audit.stages.join(' · ')}.</p>
          </details>
        ) : null}
      </td>
      <td className="r num">
        {audit.cost ? (
          <>
            {audit.cost.words}
            <br />
            <span className={`small ${audit.cost.close ? 'muted' : 'warnnum'}`}>{audit.cost.gap}</span>
            <br />
            <span className="small muted">DataForSEO {audit.cost.data}</span>
          </>
        ) : (
          <span className="small muted">Not added up yet</span>
        )}
      </td>
    </tr>
  );
}

function Audits({ log: { lines, record } }: { log: AuditLog }) {
  return (
    <Card
      id="audits"
      title="Instant audits, timed and costed"
      sub={`Newest first${lines.length >= AUDITS_LISTED ? `, the latest ${AUDITS_LISTED}` : ''}. Gate 1 asks for a link inside ${AUDIT_TIME_LIMIT_MINUTES} minutes of the start, and the measured cost should stay within ${formatPercent(AUDIT_COST_TOLERANCE, 0)} of the plan, ${auditCost(AUDIT_QUESTIONS)} for ${AUDIT_QUESTIONS} questions. DataForSEO’s part is what its dashboard should show for the same tasks; the models took the rest.`}
    >
      {lines.length === 0 ? (
        <Empty title="No audits yet">Each one shows here with its times, its engines and its cost.</Empty>
      ) : (
        <>
          {record ? (
            <p className="small">
              <b>{record.published}</b> published, <b>{record.inTime}</b> of them inside{' '}
              {AUDIT_TIME_LIMIT_MINUTES} minutes · half took <b>{record.typical}</b> or less, the longest{' '}
              <b>{record.longest}</b> · <b>{record.again}</b> asked for missing answers again ·{' '}
              <b>{record.cost}</b> in all, <span className={record.close ? '' : 'warnnum'}>{record.gap}</span>
            </p>
          ) : (
            <p className="small muted">None is published yet, so there is nothing to hold against Gate 1.</p>
          )}
          <div className="scroll">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Audit</th>
                  <th>Start to link</th>
                  <th>Answers</th>
                  <th className="r">Cost</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((audit) => (
                  <AuditRow key={audit.id} audit={audit} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}

// Names that are no brand anywhere (step 11, F4-08) ---------------------------------------------------

function IgnoredNames({ groups }: { groups: readonly GlobalNameGroup[] }) {
  return (
    <Card
      id="ignored-names"
      title="Names that are no brand"
      sub="Publishers, marketplaces and generic words, for every project and audit: never queued as new brands, and left out of positions, winners and share of voice. A project that tracks one of them as a rival still counts it. A change has every tracked project’s past answers read again, at no cost."
    >
      <GlobalNames groups={groups} />
    </Card>
  );
}

function NewPilot({ plans }: { plans: readonly PlanRow[] }) {
  const pilot = plans.find((plan) => plan.id === 'pilot');
  const terms = pilot
    ? [
        pilot.projects_limit === null
          ? 'client projects not limited'
          : countOf('projects', pilot.projects_limit, true),
        pilot.prompts_limit === null ? 'prompts not limited' : countOf('prompts', pilot.prompts_limit),
        pilot.audits_limit === null ? 'audits not limited' : countOf('audits', pilot.audits_limit),
        pilot.white_label ? 'white-label reports' : null,
      ].filter((term): term is string => term !== null)
    : [];
  return (
    <Card
      title="New pilot workspace"
      sub={
        pilot
          ? `An agency workspace on the ${pilot.name} plan, free for ${pilot.days ?? 30} days: ${terms.join(', ')}. Its Owner signs up and confirms their email first.`
          : 'The pilot plan is missing from the plans table.'
      }
    >
      <PilotForm countries={countryOptions()} />
    </Card>
  );
}

/**
 * The founders' internal console (step 04 section 4.7; SP-08, SP-31): queues and the age of their
 * oldest job, dead letters to inspect, retry or discard, the DataForSEO balance, the day's spend and
 * the failure rate per engine, with the alerts and the pause switch; and every workspace with its
 * plan and usage, where pilots are set up, plans changed by hand and trials extended (step 07
 * section 4.6); how the business does, what each account costs us, what was paid, giving it back, the
 * monthly books for our accountant, and what taking payment needs (step 15); every instant audit with its
 * times and cost (step 10); and the names no project counts as a brand (step 11). Only the people in
 * `platform_admins` see it; to anyone else it does not exist.
 */
export default async function AdminPage() {
  const user = await requireConsentedUser('/admin');
  const supabase = await createClient();
  if (!(await isPlatformAdmin(supabase, user.id))) notFound();
  const now = new Date();
  const [
    view,
    figures,
    workspaces,
    plans,
    payments,
    books,
    settings,
    accounts,
    volume,
    audits,
    ignored,
    clientAlerts,
  ] = await Promise.all([
    fetchOpsView(supabase, now),
    fetchFigures(supabase, now),
    fetchAdminWorkspaces(supabase),
    fetchPlans(supabase),
    fetchAdminPayments(supabase),
    fetchBooks(supabase, now),
    fetchBillingSettings(supabase, now),
    fetchBillingAccounts(supabase),
    fetchTrackingVolume(supabase),
    fetchAuditLog(supabase),
    fetchGlobalNames(supabase),
    fetchAlertSwitch(supabase),
  ]);
  const { snapshot } = view;

  return (
    <div className="console">
      <header className="console-bar">
        <Logo size={22} />
        <b>{PRODUCT.name} · internal console</b>
        <span className="grow">Our team only. Customers never see this.</span>
        <a href="#costs" className="btn sm">
          Costs
        </a>
        <a href="#workspaces" className="btn sm">
          Workspaces
        </a>
        <a href="#payments" className="btn sm">
          Payments
        </a>
        <a href="#billing" className="btn sm">
          Billing
        </a>
        <a href="#volume" className="btn sm">
          Volume
        </a>
        <a href="#audits" className="btn sm">
          Audits
        </a>
        <a href="#ignored-names" className="btn sm">
          Ignored names
        </a>
        <Link href="/" className="btn sm">
          <Icon name="arrowl" size={15} />
          Back to the app
        </Link>
      </header>
      <main className="wrap">
        <PageHead
          title="Platform health"
          sub={
            snapshot
              ? `As the workers saw it at ${formatDateTime(snapshot.takenAt)}. They look again every ${MINUTES} minutes; reload the page for the latest.`
              : 'The workers have not reported yet.'
          }
        />
        <div className="stack">
          {view.pause ? <PauseBanner pause={view.pause} /> : null}
          {snapshot?.stale ? (
            <Notice tone="warn" icon="clock">
              <b>This snapshot is {formatAge(snapshot.ageSeconds)} old.</b> The workers’ monitor should write
              one every {MINUTES} minutes: check the worker service and Sentry.
            </Notice>
          ) : null}
          <BusinessTiles tiles={figures.tiles} />
          <Stats view={view} snapshot={snapshot} />
          {snapshot ? (
            <>
              <div className="grid g21">
                <Engines snapshot={snapshot} />
                <Spend snapshot={snapshot} month={figures.spend} />
              </div>
              <div className="grid g2">
                <Queues snapshot={snapshot} view={view} />
                <ProviderCodes codes={figures.codes} />
              </div>
            </>
          ) : (
            <section className="card">
              <Empty title="No snapshot yet">
                The workers’ monitor writes one every {MINUTES} minutes once the worker runs. Until then the
                queues, the balance, the day’s spend and the failure rates are not known.
              </Empty>
            </section>
          )}
          <AccountCosts accounts={figures.accounts} />
          <Alerts view={view} />
          <DeadLetters view={view} />
          <ClientAlerts since={clientAlerts?.since ?? null} />
          <Workspaces workspaces={workspaces} plans={plans} now={now} />
          <Payments payments={payments} />
          <PaymentFees fees={figures.fees} />
          <Books months={books} />
          <TakingPayment settings={settings} />
          <Gstins accounts={accounts} />
          <Currencies accounts={accounts} currencies={pricedCurrencies(plans)} />
          <Volume volume={volume} />
          <Audits log={audits} />
          <IgnoredNames groups={ignored} />
          <NewPilot plans={plans} />
        </div>
      </main>
    </div>
  );
}
