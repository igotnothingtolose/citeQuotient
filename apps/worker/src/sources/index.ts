/**
 * Source gaps' own work, for the demo data (`pnpm seed:spec`, step 12 section 8): the seed has the
 * worker's checks read the pages it makes up, and write the briefs, so its screens show what they find.
 */
export { pageKey } from '../audit/pages';
export type { PageStore } from '../fetcher/fetcher';
export { writeBrief } from './brief';
export type { SourceDeps } from './deps';
export { checkPage } from './page';
export { settledKeys, sourceProject } from './project';
export { checkOwnSite } from './site';
