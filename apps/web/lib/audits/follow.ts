import { isAuditRunning } from '@cq/core';
import type { ProgressView } from './progress';

/*
 * How the running page follows an audit (step 10 section 4.1), apart from React so it can be tested.
 */

export const FOLLOW_MS = 3_000;
/** After this many failed looks in a row the page says that it has lost touch. */
const LOST_AFTER = 3;

export interface FollowDeps {
  /** The audit's progress; null when the person is no longer signed in or the audit is gone. */
  readonly read: () => Promise<ProgressView | null>;
  /** Waits this long, and then until somebody looks at the page. */
  readonly wait: (ms: number) => Promise<void>;
  /** False once the person has left the page. */
  readonly live: () => boolean;
}

export type Followed =
  | { readonly kind: 'progress'; readonly view: ProgressView }
  /** The last looks failed; it keeps trying. */
  | { readonly kind: 'lost' }
  /** Signed out, or the audit was deleted: there is nothing more to follow. */
  | { readonly kind: 'gone' };

/** Looks every three seconds until the audit ends, one look at a time. */
export async function followAudit(deps: FollowDeps, show: (seen: Followed) => void): Promise<void> {
  let failed = 0;
  for (;;) {
    await deps.wait(FOLLOW_MS);
    if (!deps.live()) return;
    let view: ProgressView | null;
    try {
      view = await deps.read();
    } catch {
      failed += 1;
      if (deps.live() && failed === LOST_AFTER) show({ kind: 'lost' });
      continue;
    }
    if (!deps.live()) return;
    if (view === null) {
      show({ kind: 'gone' });
      return;
    }
    failed = 0;
    show({ kind: 'progress', view });
    if (!isAuditRunning(view.state)) return;
  }
}

/** "4:07", and "1:02:09" for an audit that waited for hours. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}
