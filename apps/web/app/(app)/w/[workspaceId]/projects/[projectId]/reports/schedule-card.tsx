'use client';

import { SEND_DAYS_OF, SEND_DAY_LABELS, type ReportSendDay } from '@cq/core';
import { startTransition, useActionState, useId, useOptimistic } from 'react';
import type { Schedule } from '../../../../../../../lib/reports/reads';
import { reportScheduleAction } from '../../../../../actions';
import type { FormState } from '../../../../../states';

/**
 * One of a project's two schedules (F6-06): on or off, the day it goes out, and whether each report waits
 * for approval. Every change is saved at once, and a refused one goes back to what it was.
 */
export function ScheduleCard({
  workspaceId,
  projectId,
  schedule,
  title,
  text,
  next,
  canReport,
}: {
  workspaceId: string;
  projectId: string;
  schedule: Schedule;
  title: string;
  text: string;
  /** "Next: Mon 28 Dec, covering 21 to 27 Dec 2026." */
  next: string;
  /** False on a plan or a project that gets no reports: then it can only be turned off. */
  canReport: boolean;
}) {
  const id = useId();
  const [state, submit] = useActionState<FormState, FormData>(reportScheduleAction, {});
  const [now, show] = useOptimistic(schedule);
  const change = (changed: Partial<Schedule>) => {
    const wanted = { ...now, ...changed };
    const form = new FormData();
    for (const [name, value] of Object.entries({
      workspaceId,
      projectId,
      kind: wanted.kind,
      sendOn: wanted.send_on,
      enabled: wanted.enabled ? 'on' : '',
      hold: wanted.hold ? 'on' : '',
    }))
      form.set(name, value);
    startTransition(() => {
      show(wanted);
      submit(form);
    });
  };
  return (
    <section className="card" aria-labelledby={`${id}t`}>
      <div className="row between nowrap" style={{ alignItems: 'flex-start' }}>
        <div>
          <h3 id={`${id}t`} style={{ fontSize: 15, margin: 0 }}>
            {title}
          </h3>
          <p className="small muted">{text}</p>
        </div>
        <input
          type="checkbox"
          className="toggle"
          aria-label={`${title} on`}
          checked={now.enabled}
          disabled={!canReport && !now.enabled}
          onChange={(event) => change({ enabled: event.target.checked })}
        />
      </div>
      <div className="grid g2 mt12">
        <div className="field">
          <label htmlFor={`${id}d`}>Sends</label>
          <select
            id={`${id}d`}
            value={now.send_on}
            onChange={(event) => change({ send_on: event.target.value as ReportSendDay })}
          >
            {SEND_DAYS_OF[schedule.kind].map((day) => (
              <option key={day} value={day}>
                {SEND_DAY_LABELS[day]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}h`}>Time</label>
          {/* The one time there is (F6-06); the prototype shows it as a list of one. */}
          <select id={`${id}h`} defaultValue="9">
            <option value="9">9:00, their own time</option>
          </select>
        </div>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={now.hold}
          onChange={(event) => change({ hold: event.target.checked })}
        />
        <span>
          <b>Hold for approval</b>
          <br />
          <span className="small muted">Your team reviews each report before it goes out.</span>
        </span>
      </label>
      {now.enabled ? (
        <p className="small muted mt8">{canReport ? next : 'No report goes out for now.'}</p>
      ) : null}
      <p className={state.error ? 'err mt8' : 'small muted mt8'} role={state.error ? 'alert' : 'status'}>
        {state.error ?? state.notice ?? ''}
      </p>
    </section>
  );
}
