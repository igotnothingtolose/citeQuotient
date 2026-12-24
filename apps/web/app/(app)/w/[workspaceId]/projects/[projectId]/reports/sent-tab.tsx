import { plural } from '@cq/audit';
import Link from 'next/link';
import { formatDays } from '../../../../../../../lib/format';
import {
  emailLines,
  fileSize,
  nameOf,
  opensOf,
  reportMoment,
  reportPill,
} from '../../../../../../../lib/reports/archive';
import { reportsHref } from '../../../../../../../lib/reports/address';
import type { Delivery, Recipient, ReportLine, ReportLink } from '../../../../../../../lib/reports/reads';
import { generateReportAction, reportAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { ConfirmButton } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { Empty } from '../../../../../shell/parts';
import { StatusPill, When, pdfHref, type Ids } from './parts';

const None = ({ why }: { why: string }) => (
  <span title={why}>
    <span aria-hidden="true">–</span>
    <span className="sr">{why}</span>
  </span>
);

/** Every report of the project (F6-11): where it stands, who got it, and how often it was opened. */
export function SentTab({
  ids,
  base,
  page,
  more,
  lines,
  deliveries,
  links,
  recipients,
  canReport,
  canReadFiles,
  now,
}: {
  ids: Ids;
  base: string;
  page: number;
  /** There is another page of older ones. */
  more: boolean;
  lines: readonly ReportLine[];
  deliveries: readonly Delivery[];
  links: ReadonlyMap<string, ReportLink>;
  recipients: readonly Recipient[];
  canReport: boolean;
  /** This server can read the storage the PDFs are in. */
  canReadFiles: boolean;
  now: Date;
}) {
  if (lines.length === 0)
    return (
      <div className="card">
        <Empty title={page > 1 ? 'No older reports' : 'No reports yet'}>
          {page > 1 ? (
            <Link href={reportsHref(base, { tab: 'sent' })}>Back to the latest ones</Link>
          ) : (
            'Every report is listed here once it is made: whom it reached, how often it was opened, and its PDF.'
          )}
        </Empty>
      </div>
    );
  const active = recipients.filter((each) => each.paused === null);
  return (
    <>
      <div className="tblwrap">
        <table className="tbl reports-tbl">
          <thead>
            <tr>
              <th>Report</th>
              <th>Period</th>
              <th>Status</th>
              <th className="r">Opens</th>
              <th className="r">Link views</th>
              <th>
                <span className="sr">What you can do</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const name = nameOf(line);
              const emails = deliveries.filter((each) => each.report_id === line.id);
              const opens = opensOf(emails);
              const link = links.get(line.id);
              const out = line.state === 'released';
              const buttons = { ...ids, reportId: line.id };
              return (
                <tr key={line.id}>
                  <td>
                    <b>{name}</b> {line.baseline ? <span className="tag">Baseline</span> : null}
                    <div className="small muted">
                      <When moment={reportMoment(line, emails, now)} />
                      {line.pdf_state === 'ready' && line.pdf_bytes !== null
                        ? ` · PDF ${fileSize(line.pdf_bytes)}`
                        : line.pdf_state === 'pending'
                          ? ' · its PDF is being made'
                          : line.pdf_state === 'failed'
                            ? ' · its PDF could not be made'
                            : ''}
                    </div>
                    {emails.length > 0 ? (
                      <details className="small">
                        <summary>{plural(emails.length, 'email')}</summary>
                        <ul className="emails">
                          {emailLines(line, emails).map((email) => (
                            <li key={email.id}>
                              {email.to}
                              <div className="muted">
                                <When moment={email.moment} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </td>
                  <td className="small period">{formatDays(line.period_from, line.period_to)}</td>
                  <td>
                    <StatusPill pill={reportPill(line, emails, now)} />
                  </td>
                  <td className="r num">{opens ?? <None why="Nobody was emailed yet" />}</td>
                  <td className="r num">{out && link ? link.views : <None why="It is not out yet" />}</td>
                  <td>
                    <div className="row nowrap" style={{ gap: 6 }}>
                      {out || line.state === 'held' ? (
                        <Link
                          className="btn sm"
                          href={reportsHref(base, { tab: line.kind, report: line.id })}
                        >
                          Open<span className="sr">: {name}</span>
                        </Link>
                      ) : null}
                      {out ? (
                        <ConfirmButton
                          action={reportAction}
                          fields={{ ...buttons, intent: 'resend' }}
                          label="Resend"
                          title={`Send “${name}” again?`}
                          text={
                            active.length === 0
                              ? 'Nobody on the list gets reports right now. Add a recipient first.'
                              : `It goes at once to everybody on the list as it is now: ${active
                                  .map((each) => each.email)
                                  .join(', ')}. Its numbers stay as they were.`
                          }
                          confirm="Send again"
                        />
                      ) : null}
                      {line.pdf_state === 'ready' && canReadFiles ? (
                        <a className="btn sm ghost" href={pdfHref(ids, line.id)}>
                          <Icon name="download" size={16} />
                          PDF<span className="sr">: {name}</span>
                        </a>
                      ) : null}
                      {line.pdf_state === 'failed' ? (
                        <ActionButton
                          action={reportAction}
                          fields={{ ...buttons, intent: 'print' }}
                          label="Make the PDF again"
                          busy="Asking for it…"
                          className="btn sm ghost"
                        />
                      ) : null}
                      {line.state === 'failed' && canReport ? (
                        <ActionButton
                          action={generateReportAction}
                          fields={{ ...ids, period: `${line.kind}:${line.period_from}` }}
                          label="Try again"
                          busy="Asking for it…"
                          className="btn sm"
                        />
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="small muted mt12">
        Opens are what mail programs tell us: some hide them, and some open every email themselves. Link views
        leave out this workspace’s own people.
      </p>
      {page > 1 || more ? (
        <nav className="row between mt12 small" aria-label="Pages of reports">
          {page > 1 ? (
            <Link href={reportsHref(base, { tab: 'sent', page: page - 1 })}>Newer reports</Link>
          ) : (
            <span />
          )}
          {more ? <Link href={reportsHref(base, { tab: 'sent', page: page + 1 })}>Older reports</Link> : null}
        </nav>
      ) : null}
    </>
  );
}
