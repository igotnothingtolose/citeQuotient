import Link from 'next/link';
import {
  approvalWords,
  failureWords,
  nameOf,
  reportMoment,
  summaryWords,
} from '../../../../../../../lib/reports/archive';
import { reportsHref } from '../../../../../../../lib/reports/address';
import type { Recipient, ReportLine } from '../../../../../../../lib/reports/reads';
import { generateReportAction, reportAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { Notice } from '../../../../../shell/parts';
import { When, type Ids } from './parts';

/** Banners at most; the rest stand under Sent reports. */
const SHOWN = 3;

/** What needs somebody. A report that failed does until a later one of its kind has taken its place. */
const needsSomebody = (line: ReportLine, _at: number, newestFirst: readonly ReportLine[]): boolean =>
  line.state === 'failed'
    ? newestFirst.find((other) => other.kind === line.kind) === line
    : line.state === 'held' || line.state === 'preparing';

/** The reports that need somebody (F6-06): those that wait for approval, are being made, or could not be. */
export function Unsent({
  ids,
  base,
  lines,
  recipients,
  canReport,
  now,
}: {
  ids: Ids;
  base: string;
  /** The project's latest reports, the newest first. */
  lines: readonly ReportLine[];
  recipients: readonly Recipient[];
  canReport: boolean;
  now: Date;
}) {
  const wanted = lines.filter(needsSomebody);
  return (
    <>
      {wanted.slice(0, SHOWN).map((line) => {
        const name = nameOf(line);
        const buttons = { ...ids, reportId: line.id };
        switch (line.state) {
          case 'held':
            return (
              <Notice
                key={line.id}
                tone="info"
                icon="clock"
                action={
                  <div className="row">
                    <Link className="btn sm" href={reportsHref(base, { tab: line.kind, report: line.id })}>
                      Preview<span className="sr">: {name}</span>
                    </Link>
                    <ActionButton
                      action={reportAction}
                      fields={{ ...buttons, intent: 'approve' }}
                      label="Approve and send"
                      busy="Approving…"
                      className="btn sm pri"
                    />
                  </div>
                }
              >
                <b>{name} is waiting for approval.</b> <When moment={reportMoment(line, [], now)} />.{' '}
                {summaryWords(line.summary)} {approvalWords(line, recipients, now)}
              </Notice>
            );
          case 'preparing':
            return (
              <Notice key={line.id} tone="acc" icon="refresh">
                <b>{name} is being made.</b>{' '}
                {line.send_on === null
                  ? 'Its numbers are frozen as they are now and its summary is written and checked. That takes a minute or two.'
                  : 'Its numbers are frozen once the period’s last answers are in, for a day at most, and its summary is written and checked.'}
              </Notice>
            );
          case 'failed':
            return (
              <Notice
                key={line.id}
                tone="warn"
                icon="warn"
                action={
                  <div className="row">
                    {canReport ? (
                      <ActionButton
                        action={generateReportAction}
                        fields={{ ...ids, period: `${line.kind}:${line.period_from}` }}
                        label="Try again"
                        busy="Asking for it…"
                        className="btn sm"
                      />
                    ) : null}
                    <ActionButton
                      action={reportAction}
                      fields={{ ...buttons, intent: 'discard' }}
                      label="Dismiss"
                      className="btn sm ghost"
                    />
                  </div>
                }
              >
                <b>{name} could not be made.</b> {failureWords(line.failure)}
              </Notice>
            );
          default:
            return null;
        }
      })}
      {wanted.length > SHOWN ? (
        <p className="small mb12">
          <Link href={reportsHref(base, { tab: 'sent' })}>
            {wanted.length - SHOWN} more under Sent reports
          </Link>
        </p>
      ) : null}
    </>
  );
}
