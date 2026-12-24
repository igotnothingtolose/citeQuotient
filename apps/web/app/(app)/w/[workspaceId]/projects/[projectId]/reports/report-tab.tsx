import { REPORT_KIND_LABELS, SEND_DAY_LABELS, reportLinkPath, type ReportKind } from '@cq/core';
import { readClientReport, readReportBranding } from '@cq/reports';
import { ClientReportView } from '@cq/reports/view';
import Link from 'next/link';
import { nameOf, reportMoment, reportPill } from '../../../../../../../lib/reports/archive';
import { reportsHref } from '../../../../../../../lib/reports/address';
import type { Delivery, MadeReport, ReportLink, Schedule } from '../../../../../../../lib/reports/reads';
import { reportAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { CopyButton } from '../../../../../shell/copy-button';
import { ConfirmButton } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { Empty } from '../../../../../shell/parts';
import { CommentButton } from './comment-button';
import { StatusPill, When, pdfHref, type Ids } from './parts';

/** What each report is, in the prototype's words. */
const About = ({ kind, schedule }: { kind: ReportKind; schedule: Schedule }) => (
  <p className="small muted">
    {kind === 'monthly'
      ? 'The web link and the PDF come from this same page. Pages are A4.'
      : `One screen${schedule.enabled ? `, sent ${SEND_DAY_LABELS[schedule.send_on]}` : ''}. Link only.`}
  </p>
);

/**
 * A report as its client sees it (F6-07, DR-01), drawn by the same components as its link and its PDF,
 * with what can be done about it. Its answers open in the app, for its own people.
 */
export function ReportTab({
  ids,
  base,
  kind,
  schedule,
  made,
  asked,
  link,
  deliveries,
  origin,
  sentOn,
  canReadFiles,
  now,
}: {
  ids: Ids;
  base: string;
  kind: ReportKind;
  schedule: Schedule;
  /** The report shown; null when there is none. */
  made: MadeReport | null;
  /** The address names a report, instead of the latest of its kind. */
  asked: boolean;
  link: ReportLink | undefined;
  deliveries: readonly Delivery[];
  origin: string;
  /** "1 December 2026"; null while it is a draft. */
  sentOn: string | null;
  canReadFiles: boolean;
  now: Date;
}) {
  const report = readClientReport(made?.report);
  const branding = readReportBranding(made?.branding);
  if (!made || !report || !branding)
    return (
      <div className="card">
        <Empty
          title={asked ? 'This report is not here' : `No ${REPORT_KIND_LABELS[kind].toLowerCase()} yet`}
          actions={
            asked ? (
              <Link className="btn" href={reportsHref(base, { tab: 'sent' })}>
                See every report
              </Link>
            ) : undefined
          }
        >
          {asked
            ? 'It was discarded, or is being made again.'
            : 'Turn its schedule on, or choose “Generate now” to see one: it waits here, and nobody gets it until you approve it.'}
        </Empty>
      </div>
    );
  const out = made.state === 'released';
  const buttons = { ...ids, reportId: made.id };
  const path = link ? reportLinkPath(link.agency_path, link.token) : null;
  return (
    <>
      <div className="row between mb12">
        <div>
          <div className="row" style={{ gap: 8 }}>
            <b>{nameOf(made)}</b>
            <StatusPill pill={reportPill(made, deliveries, now)} />
            {asked ? (
              <Link className="small" href={reportsHref(base, { tab: kind })}>
                Show the latest
              </Link>
            ) : null}
          </div>
          <p className="small muted">
            <When moment={reportMoment(made, deliveries, now)} />
          </p>
          <About kind={kind} schedule={schedule} />
        </div>
        <div className="row">
          {out && path ? <CopyButton text={`${origin}${path}`} label="Copy link" /> : null}
          <CommentButton
            workspaceId={ids.workspaceId}
            reportId={made.id}
            comments={made.comments}
            signedBy={branding.owner === 'agency' ? branding.name : null}
            out={out}
          />
          {kind === 'weekly' ? null : made.pdf_state === 'ready' && canReadFiles ? (
            <a className="btn" href={pdfHref(ids, made.id)}>
              <Icon name="download" size={16} />
              Download PDF
            </a>
          ) : made.pdf_state === 'failed' ? (
            <ActionButton
              action={reportAction}
              fields={{ ...buttons, intent: 'print' }}
              label="Make the PDF again"
              busy="Asking for it…"
              icon="file"
            />
          ) : (
            <span className="small muted" role="status">
              {made.pdf_state === 'pending'
                ? 'Making the PDF…'
                : out
                  ? 'The PDF is made, but this server cannot read the storage it is in.'
                  : 'Its PDF is made once it is approved.'}
            </span>
          )}
          {out ? null : (
            <>
              <ConfirmButton
                action={reportAction}
                fields={{ ...buttons, intent: 'discard' }}
                label="Discard"
                className="btn ghost"
                title={`Discard “${nameOf(made)}”?`}
                text="Nobody gets this draft, and it leaves the list. You can generate the same period again."
                confirm="Discard"
                danger
              />
              <ActionButton
                action={reportAction}
                fields={{ ...buttons, intent: 'approve' }}
                label="Approve and send"
                busy="Approving…"
                className="btn pri"
              />
            </>
          )}
        </div>
      </div>
      <ClientReportView
        report={report}
        branding={branding}
        comments={made.comments}
        sentOn={sentOn}
        answerHref={(answer) => `${base}/answers/${answer}`}
      />
    </>
  );
}
