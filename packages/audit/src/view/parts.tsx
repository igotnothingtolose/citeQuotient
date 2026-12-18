import { ENGINE_LABELS, type Language } from '@cq/core';
import { AnswerView, LANG_ATTRIBUTES, LINK_REL, NO_MODEL_LABEL, captureTime } from '@cq/evidence';
import { Logo } from '@cq/ui';
import type { ReactNode } from 'react';
import type { ReportBranding } from '../branding';
import { MARKET_TIME_ZONES, type AuditReport, type ExactAnswer, type Figure } from '../report';
import { listWords } from '../words';

/** What every page of the report is drawn from. */
export interface PageProps {
  readonly report: AuditReport;
  readonly branding: ReportBranding;
}

/** The report's six A4 pages (DR-01). */
export const REPORT_PAGES = 6;

/** Whose report it is: the logo, or a mark and the name. An agency's never shows ours (F1-13). */
export function ReportMark({ branding }: { branding: ReportBranding }) {
  if (branding.logo)
    return (
      // A data URL frozen with the report: there is nothing to optimise and nobody to fetch it from.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={branding.logo} alt={branding.name} />
    );
  return (
    <>
      {branding.owner === 'ours' ? (
        <Logo size={20} />
      ) : (
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M9 0 10.9 7.1 18 9 10.9 10.9 9 18 7.1 10.9 0 9 7.1 7.1Z" fill="var(--p-acc)" />
        </svg>
      )}
      <span>{branding.name}</span>
    </>
  );
}

/** One A4 page: a sheet of paper on screen, a page of the PDF in print. */
export function Sheet({
  report,
  branding,
  page,
  children,
}: PageProps & { page: number; children: ReactNode }) {
  return (
    // The PDF service keeps each sheet to one page.
    <section className="paper" data-sheet="" aria-label={`Page ${page} of ${REPORT_PAGES}`}>
      <div className="phd">
        <div className="pmark">
          <ReportMark branding={branding} />
        </div>
        <span className="pmeta">AI visibility audit · {report.brand}</span>
      </div>
      {children}
      <div className="pfoot">
        <span>{branding.footer ?? branding.name}</span>
        <span>
          Page {page} of {REPORT_PAGES}
        </span>
      </div>
    </section>
  );
}

/** A table that scrolls sideways on a phone, reachable by keyboard there. */
export function ReportTable({
  label,
  kind,
  children,
}: {
  label: string;
  /** `proof`: the first column holds sentences; `list`: short rows, set close in print. */
  kind?: 'proof' | 'list';
  children: ReactNode;
}) {
  return (
    <div className="pscroll" role="region" aria-label={label} tabIndex={0}>
      <table className={kind ? `ptbl ${kind}` : 'ptbl'}>{children}</table>
    </div>
  );
}

/** A number with the lowest and highest of its runs under it (DR-02). */
export function FigureCell({ figure }: { figure: Figure }) {
  return (
    <td className="r">
      {figure.text}
      {figure.range ? <small>{figure.range}</small> : null}
    </td>
  );
}

export function TileView({
  label,
  value,
  of,
  note,
  warn = false,
  words = false,
}: {
  label: string;
  value: string;
  of?: string | null;
  note: string;
  warn?: boolean;
  /** The value is words, not a number: set smaller. */
  words?: boolean;
}) {
  return (
    <div className="pt">
      <span>{label}</span>
      <b className={[warn ? 'warn' : '', words ? 'words' : ''].filter(Boolean).join(' ') || undefined}>
        {value}
        {of ? <small>{of}</small> : null}
      </b>
      <p>{note}</p>
    </div>
  );
}

/** A labelled bar; its length is the share of the longest one's. */
export function Bar({
  name,
  note,
  value,
  longest,
  text,
  range,
  accent,
}: {
  name: string;
  note?: string | null;
  value: number | null;
  longest: number;
  text: string;
  range?: string | null;
  accent: boolean;
}) {
  const width = value === null || longest <= 0 ? 0 : (value / longest) * 100;
  return (
    <div className={accent ? 'pbar me' : 'pbar'}>
      <span>
        {name}
        {note ? <small>{note}</small> : null}
      </span>
      <span className="track" aria-hidden="true">
        <span className="fill" style={{ width: `${width.toFixed(1)}%` }} />
      </span>
      <span className="v">
        {text}
        {range ? <small>{range}</small> : null}
      </span>
    </div>
  );
}

/** A link to a page that the answers cite, as every link in a rendered answer is (F3-02). */
export function CitedLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel={LINK_REL}>
      {children}
    </a>
  );
}

/** "ChatGPT · run 2 of 3 · 7 September 2026, 10:42 IST · gpt-6" (SP-36). */
export function answerMeta(answer: ExactAnswer, report: Pick<AuditReport, 'market'>): string {
  return [
    ENGINE_LABELS[answer.engine],
    `run ${answer.run} of ${answer.of}`,
    answer.capturedAt
      ? captureTime(answer.capturedAt, MARKET_TIME_ZONES[report.market])
      : 'Capture time not given',
    answer.model ?? NO_MODEL_LABEL,
  ].join(' · ');
}

/** Sites listed under an answer on the page; its own window lists them all. */
const SOURCES_SHOWN = 8;

export const langOf = (language: Language): string => LANG_ATTRIBUTES[language];

/** An answer word for word, with the sites it cites and whether it names the prospect (F1-14). */
export function ExactAnswerText({
  answer,
  language,
  opening,
}: {
  answer: ExactAnswer;
  language: Language;
  /** On the report's page: about this many lines show. */
  opening?: number;
}) {
  const shown = opening === undefined ? answer.sources : answer.sources.slice(0, SOURCES_SHOWN);
  const more = answer.sources.length - shown.length;
  return (
    <>
      <AnswerView
        markdown={answer.markdown}
        highlights={answer.highlights}
        lang={langOf(language)}
        opening={
          opening === undefined
            ? undefined
            : { lines: opening, onPaper: 'The answer goes on; the web report shows all of it.' }
        }
      />
      <p className="pnote">
        {shown.length > 0
          ? `Sources cited: ${more > 0 ? `${shown.join(', ')} and ${more} more` : listWords(shown)}`
          : 'The answer shows no sources'}
        {' · '}
        <b>{answer.note}</b>
      </p>
    </>
  );
}
