import { isClientLinkToken } from '../evidence/shared';

/*
 * The report's public link (step 10 section 4.5; F1-13): /a/{token} opens it without signing in. The
 * token is 32 random bytes, like a client link's, and only shared_audit can tell whose it is.
 */

/** A report link's token as issued; anything else is not looked up at all. */
export const isReportToken = isClientLinkToken;

/** Where a prospect opens the report. */
export function reportLinkPath(token: string): string {
  return `/a/${encodeURIComponent(token)}`;
}

/** The parts of a browser that counting a view needs. */
export interface ReportBrowser {
  readonly document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  readonly storage: () => Pick<Storage, 'getItem' | 'setItem'>;
  readonly send: (url: string) => void;
}

/**
 * Counts one opening of the report per browser tab, once the page is really seen: link previews, crawlers
 * and the PDF printer run no script, and a page opened in the background counts when it is looked at.
 * The database leaves out the workspace's own people. Returns what stops waiting.
 */
export function countWhenSeen(path: string, browser: ReportBrowser): () => void {
  const { document } = browser;
  const stop = () => document.removeEventListener('visibilitychange', count);
  function count() {
    if (document.visibilityState !== 'visible') return;
    stop();
    const key = `report-view:${path}`;
    try {
      const storage = browser.storage();
      if (storage.getItem(key)) return;
      storage.setItem(key, '1');
    } catch {
      // A browser may refuse to keep anything; the opening still counts.
    }
    browser.send(`${path}/view`);
  }
  document.addEventListener('visibilitychange', count);
  count();
  return stop;
}
