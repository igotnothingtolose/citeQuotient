import { clientReportPdfObjectKey } from '@cq/adapters';
import { reportLinkPath } from '@cq/core';
import { claimReportPdf, failReportPdf, saveReportPdf } from '@cq/db/pipeline';
import type { ReportDeps } from './deps';

/*
 * A monthly report's PDF (step 13 section 4.5; F6-10, SP-28): once the report is let out, the PDF service
 * prints the page its client opens, and our own storage keeps it. It is printed again after a comment, so
 * that the page and the PDF say the same (DR-01).
 */

const PRINTS_PER_LOOK = 5;

/** Prints what is due, one after another: the service prints one page at a time. */
export async function printReports(deps: ReportDeps, errors: unknown[]): Promise<number> {
  const { db, files, print, log } = deps;
  let printed = 0;
  for (let count = 0; count < PRINTS_PER_LOOK; count += 1) {
    const job = await claimReportPdf(db, deps.now());
    if (job === null) break;
    if (print === null) {
      log.warn(`reports: report ${job.id} goes without a PDF, as there is no PDF service`);
      await failReportPdf(db, job, job.attempt);
      continue;
    }
    try {
      const pdf = await print(reportLinkPath(job.agencyPath, job.token));
      const key = clientReportPdfObjectKey(job.token);
      await files.putFile(key, pdf, 'application/pdf');
      if (await saveReportPdf(db, job, { key, bytes: pdf.byteLength })) printed += 1;
    } catch (error) {
      log.warn(`reports: report ${job.id} was not printed, attempt ${job.attempt}`);
      errors.push(error);
      await failReportPdf(db, job);
    }
  }
  return printed;
}
