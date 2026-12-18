import type { FileStore } from '@cq/adapters';
import type { DnsOutcome } from '@cq/onboarding';
import type { ExtractionModels } from '../extract/project';
import type { FetcherDeps } from '../fetcher/fetcher';
import type { SetupPageReader } from '../setup/site-check';
import type { PrintReport } from './pdf';

/** What an audit's stages use besides the pipeline's context; tests pass fakes. */
export interface AuditDeps {
  /** The page fetcher: the prospect's robots.txt and the pages the answers cite. */
  readonly fetcher: FetcherDeps;
  /** The prospect's own pages, through the same fetcher. */
  readonly readPage: SetupPageReader;
  /** DNS, as the domain check looks sites up. */
  readonly resolve: (host: string) => Promise<DnsOutcome>;
  /** The extraction model reads names and facts; Claude Sonnet drafts questions and words fixes (R-12). */
  readonly models: ExtractionModels;
  /** Where the PDFs are kept, and stored files are removed from. */
  readonly files: Pick<FileStore, 'putFile' | 'deleteFile'>;
  /** The PDF service; null when there is none, and reports are published without a PDF. */
  readonly print: PrintReport | null;
  /** Our name and sign-up page, for the reports that carry our branding (F1-13). */
  readonly product: { readonly name: string; readonly url: string };
}
