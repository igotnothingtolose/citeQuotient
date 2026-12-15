import {
  FAILURE_RATE_ALERT,
  FAILURE_RATE_MIN_FINISHED,
  FAILURE_RATE_WINDOW_HOURS,
  MONITOR_EVERY_SECONDS,
  QUEUE_DELAY_ALERT_SECONDS,
  formatMicros,
} from '@cq/core';
import { Logo, PRODUCT } from '@cq/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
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
import { requireConsentedUser } from '../../lib/auth/session';
import { formatDateTime } from '../../lib/format';
import { createClient } from '../../lib/supabase/server';
import { ConfirmButton } from '../(app)/shell/dialog';
import { Icon } from '../(app)/shell/icons';
import { Empty, Notice, PageHead } from '../(app)/shell/parts';
import '../(app)/shell.css';
import { deadLetterAction, resolveAlertAction, resumeSubmissionsAction } from './actions';
import './admin.css';

export const metadata: Metadata = { title: 'Internal console' };

const MINUTES = MONITOR_EVERY_SECONDS / 60;
/** The part of a dead letter's job data the page prints; the rest is cut. */
const DATA_SHOWN = 4000;

function Card({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>{title}</h3>
          {sub ? <p>{sub}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

function Stat({ k, v, d }: { k: string; v: ReactNode; d: ReactNode }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v num">{v}</div>
      <div className="d">{d}</div>
    </div>
  );
}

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

function Spend({ snapshot }: { snapshot: SnapshotHealth }) {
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
      </dl>
      <p className="small muted mt12">
        Spend counts DataForSEO tasks, Content Parsing page reads and model calls since 00:00 UTC, at the cost
        DataForSEO returned. Model calls start with extraction.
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
 * The founders' internal console (step 04 section 4.7; SP-08, SP-31): queues and the age of their
 * oldest job, dead letters to inspect, retry or discard, the DataForSEO balance, the day's spend and
 * the failure rate per engine, with the alerts and the pause switch. Only the people in
 * `platform_admins` see it; to anyone else it does not exist.
 */
export default async function AdminPage() {
  const user = await requireConsentedUser('/admin');
  const supabase = await createClient();
  if (!(await isPlatformAdmin(supabase, user.id))) notFound();
  const view = await fetchOpsView(supabase, new Date());
  const { snapshot } = view;

  return (
    <div className="console">
      <header className="console-bar">
        <Logo size={22} />
        <b>{PRODUCT.name} · internal console</b>
        <span className="grow">Our team only. Customers never see this.</span>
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
          <Stats view={view} snapshot={snapshot} />
          {snapshot ? (
            <>
              <div className="grid g21">
                <Engines snapshot={snapshot} />
                <Spend snapshot={snapshot} />
              </div>
              <Queues snapshot={snapshot} view={view} />
            </>
          ) : (
            <section className="card">
              <Empty title="No snapshot yet">
                The workers’ monitor writes one every {MINUTES} minutes once the worker runs. Until then the
                queues, the balance, the day’s spend and the failure rates are not known.
              </Empty>
            </section>
          )}
          <Alerts view={view} />
          <DeadLetters view={view} />
        </div>
      </main>
    </div>
  );
}
