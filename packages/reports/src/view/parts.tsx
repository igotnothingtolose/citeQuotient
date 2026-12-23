import type { VerdictPill } from '@cq/core';
import type { ReportCommentPlace } from '@cq/core';
import { accentStyle, ReportMark } from '@cq/audit/branding';
import type { ReactNode } from 'react';
import type { ClientReportBranding } from '../branding';
import type { ClientReport } from '../report';

/** What the agency has written beside a report's numbers (F6-12), by the place it stands. */
export type ReportComments = Readonly<Partial<Record<ReportCommentPlace, string>>>;

/** What every page of a client report is drawn from. */
export interface ReportViewProps<R extends ClientReport = ClientReport> {
  readonly report: R;
  readonly branding: ClientReportBranding;
  readonly comments?: ReportComments;
  /** "1 December 2026"; left out while it is a draft. */
  readonly sentOn?: string | null;
  /** Where an answer opens (F6-04); without it the engine's name stands alone. */
  readonly answerHref?: (link: string) => string;
}

/** The desk its sheets lie on, in the sender's colour. */
export function Desk({
  branding,
  printable = false,
  children,
}: {
  branding: ClientReportBranding;
  /** The PDF service prints only a page that is marked so: never a notice, never a sign-in page. */
  printable?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="paperwrap" data-printable={printable ? '' : undefined} style={accentStyle(branding)}>
      {children}
    </div>
  );
}

/** One A4 page: a sheet of paper on screen, a page of the PDF in print. */
export function Sheet({
  branding,
  what,
  page,
  of,
  children,
}: {
  branding: ClientReportBranding;
  /** "Monthly AI visibility report · Corvana CRM". */
  what: string;
  page: number;
  of: number;
  children: ReactNode;
}) {
  return (
    <section className="paper" data-sheet="" aria-label={`Page ${page} of ${of}`}>
      <div className="phd">
        <div className="pmark">
          <ReportMark branding={branding} />
        </div>
        <span className="pmeta">{what}</span>
      </div>
      {children}
      <div className="pfoot">
        <span>{branding.footer ?? branding.name}</span>
        <span>
          Page {page} of {of}
        </span>
      </div>
    </section>
  );
}

const PILL_CLASS: Readonly<Record<VerdictPill['tone'], string>> = {
  better: 'pchip r',
  worse: 'pchip m',
  swing: 'pchip n',
  none: 'pchip n',
};

/** "Real change" or "Within normal swing", always in words (F2-11). */
export const Verdict = ({ pill }: { pill: VerdictPill | null }) =>
  pill ? <span className={PILL_CLASS[pill.tone]}>{pill.text}</span> : null;

/** A comment stands beside its number and prints with it; the number itself never changes (F6-12). */
export function Comment({
  place,
  comments,
  branding,
}: {
  place: ReportCommentPlace;
  comments: ReportComments | undefined;
  branding: ClientReportBranding;
}) {
  const text = comments?.[place];
  return text ? (
    <p className="pcomment">
      <b>{branding.owner === 'agency' ? `${branding.name}: ` : 'Comment: '}</b>
      {text}
    </p>
  ) : null;
}

/** Opens the exact answer behind a number where the page has a link for it, and is plain text elsewhere. */
export const AnswerLink = ({
  link,
  answerHref,
  children,
}: {
  link: string | null;
  answerHref: ReportViewProps['answerHref'];
  children: ReactNode;
}) => (link && answerHref ? <a href={answerHref(link)}>{children}</a> : <>{children}</>);

/** The headline, what the report covers, and its summary: the top of either report. */
export function Opening({ report, branding, comments, sentOn }: ReportViewProps) {
  return (
    <>
      <p className="peb">{report.eyebrow}</p>
      <h1>{report.headline}</h1>
      <p className="pnote pabout">
        {report.subline}
        {sentOn ? ` · sent ${sentOn}` : ''}
      </p>
      <p className="psummary">{report.summary.sentences.join(' ')}</p>
      <p className="pnote">
        {report.summary.by === 'model'
          ? 'Summary written by AI from this report’s numbers. Every number was checked against the data before sending.'
          : 'Summary put together from this report’s numbers.'}
      </p>
      <Comment place="report" comments={comments} branding={branding} />
    </>
  );
}

/** "What changed": the dated events lettered on the chart. */
export const Events = ({ events }: Pick<ClientReport, 'events'>) => (
  <ul className="pevents">
    {events.map((event) => (
      <li key={event.letter}>
        <i>{event.letter}</i>
        <b>{event.day}</b>
        <span>{event.text}</span>
      </li>
    ))}
  </ul>
);
