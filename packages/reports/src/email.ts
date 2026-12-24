import type { ClientReport } from './report';
import { shortDay } from './words';

/** What the email that brings a report says of it (F6-10), from the frozen report alone. */
export interface ReportEmailWords {
  readonly subject: string;
  /** "your November report is ready". */
  readonly ready: string;
  /** The report's headline as a sentence. */
  readonly sentence: string;
  /** What its numbers were counted over (DR-02). */
  readonly basis: string;
}

export function reportEmailWords(report: ClientReport): ReportEmailWords {
  const { client, soFar, headline } = report;
  const kind = report.baseline ? 'baseline report' : 'report';
  const words = {
    // A month's headline says "rose" or "fell" of a real change only; a week's says so itself.
    sentence: `${headline}${
      report.kind === 'monthly' && !report.baseline && / (?:rose|fell) /.test(headline)
        ? ', a real change'
        : ''
    }.`,
    basis: `Counted over ${report.asked}.`,
  };
  if (report.kind === 'weekly') {
    const week = `week of ${shortDay(report.from)}${soFar ? ' so far' : ''}`;
    return {
      ...words,
      subject: `Your AI visibility summary for ${client}: ${week}`,
      ready: `your summary of the ${week} is ready`,
    };
  }
  const month = report.periods.now;
  return soFar
    ? {
        ...words,
        subject: `Your AI visibility report for ${client}: ${month} so far`,
        ready: `your report on ${month} so far is ready`,
      }
    : {
        ...words,
        subject: `Your ${month} AI visibility ${kind} for ${client}`,
        ready: `your ${month} ${kind} is ready`,
      };
}

/** What its PDF is called once it is saved: "Corvana CRM - November 2026 report.pdf". */
export const reportFileName = (report: Pick<ClientReport, 'client' | 'title'>): string =>
  `${`${report.client} - ${report.title}`
    .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150)}.pdf`;
