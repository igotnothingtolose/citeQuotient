/**
 * The vocabulary of source gaps and the fix list (step 12; F5): what a page check found, what a fix
 * asks for, where it stands and who does it. The database, the worker and the screens read them from
 * here.
 */

/**
 * What reading a cited page found (F1-10, F5-05):
 * - `rivals_not_you`: names a rival, and the client nowhere;
 * - `names_you`: names the client;
 * - `no_rivals`: names neither;
 * - `not_sure`: names a rival, and something that may be the client, or was cut short;
 * - `not_checked`: the page could not be read (SP-35).
 */
export const PAGE_VERDICTS = ['rivals_not_you', 'names_you', 'no_rivals', 'not_sure', 'not_checked'] as const;
export type PageVerdict = (typeof PAGE_VERDICTS)[number];

/** Who decided it: the alias search, the small model on a doubtful page, or a person ("names us"). */
export const PAGE_DECIDERS = ['search', 'model', 'person'] as const;
export type PageDecider = (typeof PAGE_DECIDERS)[number];

/**
 * What a fix asks for (F5-09). `community` is the prototype's eighth type: a thread nobody can edit,
 * where an honest, disclosed reply is what is left (F5-14).
 */
export const FIX_TYPES = [
  'get_listed',
  'comparison_page',
  'add_faq',
  'add_schema',
  'update_fact',
  'unblock_crawler',
  'refresh_page',
  'community',
] as const;
export type FixType = (typeof FIX_TYPES)[number];

export const FIX_TYPE_LABELS: Readonly<Record<FixType, string>> = {
  get_listed: 'Get listed on a page',
  comparison_page: 'Create a comparison page',
  add_faq: 'Add an FAQ',
  add_schema: 'Add schema',
  update_fact: 'Update a fact',
  unblock_crawler: 'Unblock a crawler',
  refresh_page: 'Refresh a page',
  community: 'Community',
};

/** Where a fix stands (F5-09). Only a person moves one to Won (F5-11). */
export const FIX_STATUSES = ['todo', 'in_progress', 'done', 'won'] as const;
export type FixStatus = (typeof FIX_STATUSES)[number];

export const FIX_STATUS_LABELS: Readonly<Record<FixStatus, string>> = {
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
  won: 'Won',
};

/** Still to be done: what the menu counts. */
export const isOpenFix = (status: FixStatus): boolean => status === 'todo' || status === 'in_progress';

/** Low: a page to refresh (F5-08), below everything that answers a lost question. */
export const FIX_PRIORITIES = ['normal', 'low'] as const;
export type FixPriority = (typeof FIX_PRIORITIES)[number];

/** The roles an owner can be named by, beside any the agency types (F5-09); a member may be linked too. */
export const FIX_OWNER_ROLES = [
  'Agency content lead',
  'Agency developer',
  'Client marketing',
  'Client',
] as const;

/** What the worker is asked for: a page to read, the client's own site, or a fix's brief. */
export const SOURCE_REQUEST_KINDS = ['page_check', 'site_check', 'brief'] as const;
export type SourceRequestKind = (typeof SOURCE_REQUEST_KINDS)[number];

/** Days from today a new fix is due unless the person says otherwise. */
export const FIX_DUE_DAYS = 14;
/** A checked page is read again after this long while answers still cite it (F5-04). */
export const PAGE_RECHECK_DAYS = 30;
/** The client pages a site check reads at most (F5-07). */
export const SITE_CHECK_PAGES = 10;
/** The pages of others a project has read in 30 days at most, the highest scores first (section 4.10). */
export const SOURCE_PAGES_PER_MONTH = 200;

/** What a month of a project's sources is planned to take (F5; section 4.10). */
export const SOURCES_MONTH = {
  /** Pages of others, the share that needs JavaScript and the share a small model reads. */
  pages: SOURCE_PAGES_PER_MONTH,
  jsShare: 0.15,
  modelShare: 0.5,
  sitePages: SITE_CHECK_PAGES,
  briefs: 8,
} as const;

/** And what each part costs, in millionths of a US dollar. */
export const SOURCES_PRICE_MICROS = {
  page: 150,
  pageWithJs: 1500,
  pageModel: 390,
  sitePage: 550,
  brief: 18_000,
} as const;

/** The planned cost of a project's month, in millionths of a US dollar: about $0.26. */
export function sourcesMonthMicros(month: {
  readonly pages: number;
  readonly jsShare: number;
  readonly modelShare: number;
  readonly sitePages: number;
  readonly briefs: number;
}): number {
  const price = SOURCES_PRICE_MICROS;
  return Math.round(
    month.pages * ((1 - month.jsShare) * price.page + month.jsShare * price.pageWithJs) +
      month.pages * month.modelShare * price.pageModel +
      month.sitePages * price.sitePage +
      month.briefs * price.brief,
  );
}
