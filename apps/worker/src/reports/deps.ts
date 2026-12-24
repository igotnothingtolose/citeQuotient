import type { Db } from '@cq/db/pipeline';
import type { Mailer } from './mailer';

/** What the work on client reports uses (step 13); tests pass fakes. */
export interface ReportDeps {
  readonly db: Db;
  /** How emails go out; null on a deployment without Resend's settings, which sends none. */
  readonly mail: Mailer | null;
  /** The web app's address: the links in the emails start with it. */
  readonly appUrl: string;
  /** Our own name: pause notices are ours, and so are the reports of plans with our branding (F6-15). */
  readonly product: { readonly name: string };
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn'>;
}
