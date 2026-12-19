import { AUDIT_LINK_DAYS, AUDIT_REUSE_HOURS, isAuditRunning } from '@cq/core';
import type { AuditRow } from '../supabase/database';

/*
 * The Audits screen's list (step 10; F1-13, F1-18): what each audit's row says, and which of them
 * count in the plan's current period.
 */

/** What a row of the list needs; the report itself stays out of it. */
export type AuditListItem = Pick<
  AuditRow,
  | 'id'
  | 'created_at'
  | 'domain'
  | 'brand_name'
  | 'category'
  | 'market'
  | 'language'
  | 'question_count'
  | 'run_at_once'
  | 'state'
  | 'started_at'
  | 'published_at'
  | 'answers_requested'
  | 'answers_returned'
  | 'link_expires_at'
  | 'link_views'
  | 'tracked_project_id'
>;

/** `questions`: drafted, or being drafted, for a person to edit; nothing has been asked yet. */
export type AuditStatus = 'client' | 'new' | 'ready' | 'running' | 'questions' | 'failed';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export function auditStatus(
  audit: Pick<AuditListItem, 'state' | 'started_at' | 'published_at' | 'tracked_project_id'>,
  now: Date,
): AuditStatus {
  if (audit.state === 'failed') return 'failed';
  if (audit.state === 'published') {
    if (audit.tracked_project_id) return 'client';
    const age = now.getTime() - Date.parse(audit.published_at ?? '');
    return age < AUDIT_REUSE_HOURS * HOUR_MS ? 'new' : 'ready';
  }
  return audit.started_at !== null && isAuditRunning(audit.state) ? 'running' : 'questions';
}

export interface LinkState {
  readonly until: string;
  readonly expired: boolean;
  /** Someone gave it more than its first 90 days. */
  readonly extended: boolean;
}

/** Where a published audit's link stands; null before there is one. */
export function linkState(
  audit: Pick<AuditListItem, 'published_at' | 'link_expires_at'>,
  now: Date,
): LinkState | null {
  const { published_at: published, link_expires_at: until } = audit;
  if (!published || !until) return null;
  const ends = Date.parse(until);
  return {
    until,
    expired: ends <= now.getTime(),
    extended: ends - Date.parse(published) > (AUDIT_LINK_DAYS + 1) * DAY_MS,
  };
}

/** When an audit counted, or was drafted if it has not run. */
export const auditDate = (audit: Pick<AuditListItem, 'created_at' | 'started_at'>): string =>
  audit.started_at ?? audit.created_at;

/** The audits of the plan's period, and the earlier ones, each newest first. */
export function byPeriod<T extends Pick<AuditListItem, 'created_at' | 'started_at'>>(
  audits: readonly T[],
  periodStart: string | null,
): { readonly current: readonly T[]; readonly earlier: readonly T[] } {
  const sorted = [...audits].sort((a, b) => Date.parse(auditDate(b)) - Date.parse(auditDate(a)));
  if (periodStart === null) return { current: [], earlier: sorted };
  const start = Date.parse(periodStart);
  return {
    current: sorted.filter((audit) => Date.parse(auditDate(audit)) >= start),
    earlier: sorted.filter((audit) => Date.parse(auditDate(audit)) < start),
  };
}

/** Audits offered at most where a project is set up without one. */
const OFFERED = 3;

/**
 * The audits a new project could start from (F8-06): published, and of a domain nobody tracks yet. The
 * newest of each domain, from a list that has the newest first.
 */
export function auditsToTrack<T extends Pick<AuditListItem, 'domain' | 'state' | 'tracked_project_id'>>(
  audits: readonly T[],
): T[] {
  const taken = new Set(audits.filter((audit) => audit.tracked_project_id).map((audit) => audit.domain));
  const offered: T[] = [];
  for (const audit of audits) {
    if (audit.state !== 'published' || taken.has(audit.domain)) continue;
    taken.add(audit.domain);
    offered.push(audit);
  }
  return offered.slice(0, OFFERED);
}
