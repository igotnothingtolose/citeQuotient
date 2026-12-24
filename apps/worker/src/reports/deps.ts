import type { FileStore } from '@cq/adapters';
import type { Db } from '@cq/db/pipeline';
import type { PrintReport } from '../audit/pdf';
import type { ExtractionModels } from '../extract/project';
import type { Mailer } from './mailer';

/** What the work on client reports uses (step 13); tests pass fakes. */
export interface ReportDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  /** Claude Sonnet writes a report's summary (R-12); without it, or when it errs, our own sentences do. */
  readonly models: ExtractionModels;
  /** Where the PDFs are kept. */
  readonly files: Pick<FileStore, 'putFile' | 'getFile'>;
  /** The PDF service; null when there is none, and reports go out as a link alone. */
  readonly print: PrintReport | null;
  /** How emails go out; null on a deployment without Resend's settings, which sends none. */
  readonly mail: Mailer | null;
  /** The web app's address: the links in the emails start with it. */
  readonly appUrl: string;
  /** Our own name: pause notices are ours, and so are the reports of plans with our branding (F6-15). */
  readonly product: { readonly name: string };
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn'>;
}
