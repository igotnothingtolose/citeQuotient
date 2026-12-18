/**
 * The instant audit's vocabulary and fixed figures (step 10; F1-02, F1-08, F1-13, F1-18): what an
 * audit goes through, how many questions it asks, when stragglers are re-requested and when it
 * closes. The worker, the web app and the report read them from here.
 */

/**
 * What an audit is doing (step 10 section 4.1):
 * - `drafting`: the site is read, its facts and crawler rules are checked and the questions drafted;
 * - `review`: the questions wait for the person to edit and run them;
 * - `collecting`: the answers are asked for, fetched and extracted;
 * - `scoring`: the cited pages are checked, the numbers computed and the fixes ranked;
 * - `published`: the report is live at its link;
 * - `failed`: something stopped it, and the audit is not counted.
 */
export const AUDIT_STATES = ['drafting', 'review', 'collecting', 'scoring', 'published', 'failed'] as const;
export type AuditState = (typeof AUDIT_STATES)[number];

/** States in which the worker has something to do. */
export const AUDIT_RUNNING_STATES: readonly AuditState[] = ['drafting', 'collecting', 'scoring'];

export const isAuditRunning = (state: AuditState): boolean => AUDIT_RUNNING_STATES.includes(state);

/** Where the report's PDF stands: it is printed after the link goes live. */
export const AUDIT_PDF_STATES = ['none', 'pending', 'ready', 'failed'] as const;
export type AuditPdfState = (typeof AUDIT_PDF_STATES)[number];

/** Questions an audit drafts, and how few and how many it may ask (F1-02). */
export const AUDIT_QUESTIONS = 20;
export const AUDIT_MIN_QUESTIONS = 15;
export const AUDIT_MAX_QUESTIONS = 25;
/** Rivals a person may name (F1-01), and how many are found in the answers when none are (F1-17). */
export const AUDIT_MAX_RIVALS = 5;

/** Minutes from the start at which missing answers are asked for again in Live mode (F1-08). */
export const AUDIT_LIVE_MINUTE = 6;
/** Minutes from the start at which the audit closes with whatever came back (F1-08). */
export const AUDIT_CLOSE_MINUTE = 9;

/** The most-cited third-party pages an audit reads (F1-10). */
export const AUDIT_PAGES_CHECKED = 60;

/** The report's link works this long unless it is extended (F1-13). */
export const AUDIT_LINK_DAYS = 90;
/** Where a prospect opens the report on the web app, without signing in; the PDF service prints it. */
export const auditLinkPath = (token: string): string => `/a/${encodeURIComponent(token)}`;
/** The same domain with the same settings within this long shows the earlier audit (section 4.6). */
export const AUDIT_REUSE_HOURS = 24;

/** What reading an audit's pages and its drafting, facts and fixes calls are expected to cost (F1-18). */
export const AUDIT_PAGES_MICROS = 35_000;
export const AUDIT_REASONING_MICROS = 30_000;
