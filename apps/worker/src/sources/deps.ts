import type { Db } from '@cq/db/pipeline';
import type { DnsOutcome } from '@cq/onboarding';
import type { ExtractionModels } from '../extract/project';
import type { FetcherDeps } from '../fetcher/fetcher';

/** What the jobs of source gaps and fixes use (step 12); tests pass fakes. */
export interface SourceDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  readonly fetcher: FetcherDeps;
  /** DNS, as the domain check looks sites up. */
  readonly resolve: (host: string) => Promise<DnsOutcome>;
  /** The extraction model reads passages and facts; Claude Sonnet words the briefs. */
  readonly models: ExtractionModels;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn'>;
  /** The address of a site's home page; tests answer with a local one. */
  readonly homeOf?: (host: string) => string;
}
