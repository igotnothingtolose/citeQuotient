import { DAY_MS } from './dates';

/** How long the copy of a workspace's data can be downloaded (step 15 section 4.7; F8-13). */
export const EXPORT_KEPT_DAYS = 7;

/** When the file of a copy that was finished then is removed. */
export const exportRemovedAt = (finishedAt: Date): Date =>
  new Date(finishedAt.getTime() + EXPORT_KEPT_DAYS * DAY_MS);
