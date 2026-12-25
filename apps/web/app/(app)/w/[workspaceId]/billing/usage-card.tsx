import { meterRows, periodWords, type MeterRow } from '@cq/billing';
import { periodDay } from '@cq/core';
import { planPeriod, type WorkspaceUsage } from '../../../../../lib/workspaces/plans';

const TITLES = { trial: 'Usage in your trial', pilot: 'Usage in your pilot' } as const;

/**
 * The usage meter (step 15 section 4.1; F8-07, F8-08), as the prototype draws it: what the workspace uses
 * of its plan this period, where it is heading at this pace, and in words what a limit stops and what goes
 * on. `@cq/billing` decides every word and number.
 */
export function UsageCard({ usage, agency, now }: { usage: WorkspaceUsage; agency: boolean; now: Date }) {
  const { kind, periodStart: start, periodEnd: end } = usage;
  const period = planPeriod(usage);
  if (!kind || !period || !start || !end) return null;
  const { day, days } = periodDay({ start, end }, now);
  const rows = meterRows(
    {
      planKind: kind,
      agency,
      period: { start, end },
      limits: usage.limits,
      used: usage.used,
      answers: usage.answers,
      stopped: usage.ended,
    },
    now,
  );
  return (
    <section className="card">
      <div className="card-h">
        <div className="t">
          <h3>{kind === 'trial' || kind === 'pilot' ? TITLES[kind] : 'Usage this period'}</h3>
          <p>
            {periodWords(period)}
            {usage.ended
              ? '. Nothing is being added now; what you have is kept.'
              : ` · day ${day} of ${days}. Warnings at 80% and 100%.`}
          </p>
        </div>
      </div>
      {rows.map((row) => (
        <Meter key={row.kind} row={row} />
      ))}
    </section>
  );
}

function Meter({ row }: { row: MeterRow }) {
  const words = [row.pace, row.gate].filter(Boolean).join(' · ');
  return (
    <div className="mb16">
      <div className="row between">
        <b>{row.label}</b>
        <span className="num">
          {row.used.toLocaleString('en-IN')}
          {row.limit === null ? ' · not limited' : ` of ${row.limit.toLocaleString('en-IN')}`}
        </span>
      </div>
      {row.share === null ? null : (
        // The words above and below say it too; the bar is for the eye.
        <div className={row.tone === 'ok' ? 'meter mt8' : `meter mt8 ${row.tone}`} aria-hidden="true">
          <i style={{ width: `${Math.min(1, row.share) * 100}%` }} />
        </div>
      )}
      {words ? <p className="small muted mt8">{words}</p> : null}
    </div>
  );
}
