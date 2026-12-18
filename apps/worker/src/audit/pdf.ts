import { auditPdfObjectKey } from '@cq/adapters';
import { auditLinkPath } from '@cq/core';
import { AUDIT_PDF_ATTEMPTS, claimAuditPdf, failAuditPdf, saveAuditPdf } from '@cq/db/pipeline';
import type { PipelineContext } from '../pipeline/context';
import type { AuditDeps } from './deps';

/**
 * The report's PDF (step 10 section 4.5; F1-13, SP-28): once an audit is published, the PDF service
 * prints the page a prospect opens, and our own storage keeps it. The web report never waits for it.
 */

/** Prints the web app's page at `path`. */
export type PrintReport = (path: string) => Promise<Uint8Array>;

/** The service gives up after 30 seconds, and may have one print to finish first. */
const ANSWER_WITHIN_MS = 70_000;

const PDF = new TextEncoder().encode('%PDF-');

/** The PDF service (`apps/renderer`) on the private network. Its errors never hold a report's address. */
export function pdfService(options: {
  readonly url: string;
  readonly token: string;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}): PrintReport {
  const address = new URL('/pdf', options.url);
  return async (path) => {
    const response = await options.fetch(address, {
      method: 'POST',
      headers: { authorization: `Bearer ${options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path }),
      signal: AbortSignal.timeout(options.timeoutMs ?? ANSWER_WITHIN_MS),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown; reason?: unknown } | null;
      const why = [body?.reason, body?.error].find((text) => typeof text === 'string');
      throw new Error(`the PDF service answered HTTP ${response.status}${why ? ` (${why})` : ''}`);
    }
    const pdf = new Uint8Array(await response.arrayBuffer());
    if (!PDF.every((byte, index) => pdf[index] === byte)) throw new Error('the PDF service sent no PDF');
    return pdf;
  };
}

/**
 * Prints one published audit and stores the PDF. False when another worker has it. One that fails is
 * tried again two minutes later, three times in all; a member can ask for it again after that.
 */
export async function printAudit(ctx: PipelineContext, deps: AuditDeps, auditId: string): Promise<boolean> {
  const job = await claimAuditPdf(ctx.db, auditId, ctx.now());
  if (job === null) return false;
  if (deps.print === null) {
    ctx.log.warn(`audit ${auditId}: a PDF was asked for, but there is no PDF service`);
    await failAuditPdf(ctx.db, auditId, AUDIT_PDF_ATTEMPTS);
    return true;
  }
  try {
    const pdf = await deps.print(auditLinkPath(job.token));
    const key = auditPdfObjectKey(job.token);
    await deps.files.putFile(key, pdf, 'application/pdf');
    await saveAuditPdf(ctx.db, auditId, { key, bytes: pdf.byteLength }, ctx.now());
    return true;
  } catch (error) {
    await failAuditPdf(ctx.db, auditId, job.attempt);
    throw error;
  }
}
