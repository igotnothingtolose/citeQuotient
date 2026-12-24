import type { AlertInput, Db } from '@cq/db/pipeline';
import type { checkToken, postMessage } from '@cq/slack';
import type { Mailer } from '../reports/mailer';

/** What the work on alerts uses (step 14); tests pass fakes. */
export interface AlertDeps {
  /** The service connection (workers only, SP-05). */
  readonly db: Db;
  /** How emails go out; null on a deployment without Resend's settings, which sends none. */
  readonly mail: Mailer | null;
  readonly slack: {
    readonly post: (
      token: string,
      message: Parameters<typeof postMessage>[1],
    ) => ReturnType<typeof postMessage>;
    readonly check: (token: string) => ReturnType<typeof checkToken>;
    /**
     * Opens the encrypted token of a workspace; null for one that this key does not open. Without a key
     * there is no opener, and every alert goes by email.
     */
    readonly open: ((tokenBox: string, workspaceId: string) => string | null) | null;
  };
  /** The web app's address: the links in the messages start with it. */
  readonly appUrl: string;
  /** Our own name: alerts are ours, to the agency's people, on every plan. */
  readonly product: { readonly name: string };
  /** Tells us, the founders, once (SP-31): never of a client by name. */
  readonly notify: (alert: AlertInput & { readonly subject: string; readonly id: string }) => void;
  readonly now: () => Date;
  readonly log: Pick<Console, 'info' | 'warn'>;
}
