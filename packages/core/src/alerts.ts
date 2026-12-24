import { REPORT_SEND_HOUR, addDays, zonedTime } from './reports';
import { MARKET_TIME_ZONES, type Market } from './scope';

/**
 * Alerts to an agency: their vocabulary, and when they may go out (step 14; F7). The database, the
 * worker, the messages and the screens read them from here. The founders' own alerts about the pipeline
 * are something else (step 04, `ops_alerts`): no agency sees those.
 */

/**
 * What an agency is told: the three fixed rules (F7-02, F7-03, F7-04), and the one note that stands in
 * for share-of-voice alerts held because an engine changed (F7-09).
 */
export const ALERT_RULES = ['sov_drop', 'new_rival', 'wrong_fact', 'engine_changed'] as const;
export type AlertRule = (typeof ALERT_RULES)[number];

/** The rules a project can turn on and off (F7-07). The engine note comes with the first of them. */
export const SWITCHED_RULES = ['sov_drop', 'new_rival', 'wrong_fact'] as const satisfies readonly AlertRule[];
export type SwitchedRule = (typeof SWITCHED_RULES)[number];

export const ALERT_RULE_LABELS: Readonly<Record<AlertRule, string>> = {
  sov_drop: 'Share-of-voice drop',
  new_rival: 'New rival',
  wrong_fact: 'Wrong fact',
  engine_changed: 'Engine changed',
};

/**
 * Which prompts a check asked: the project's weekly ones, all in for the week, or its daily ones for a
 * day. The rules run once for each.
 */
export const ALERT_CADENCES = ['weekly', 'daily'] as const;
export type AlertCadence = (typeof ALERT_CADENCES)[number];

/** Why an alert is closed. */
export const ALERT_CLOSINGS = [
  // Somebody did something about it (F7-11).
  'rival_added',
  'alias_added',
  'name_ignored',
  'facts_updated',
  'rule_off',
  // It went away on its own, or there is nothing left to compare it with.
  'recovered',
  'new_level',
  'not_seen',
  'not_comparable',
  // A note asks for nothing, so it is closed from the start.
  'note',
] as const;
export type AlertClosing = (typeof ALERT_CLOSINGS)[number];

/** How an alert is told: for the first time, because it got worse, or because it still stands (F7-05). */
export const ALERT_TELLINGS = ['new', 'worse', 'still'] as const;
export type AlertTelling = (typeof ALERT_TELLINGS)[number];

/** The same alert is not sent again within this many days, unless it got worse (F7-05). */
export const ALERT_COOL_DOWN_DAYS = 7;

/** A project is muted for this long at a time (F7-05). */
export const ALERT_MUTE_DAYS = 7;

/** A name or a claim that turns up in none of this many checks in a row is gone, and its alert closes. */
export const ALERT_GONE_CHECKS = 3;

/** Where one message of alerts is: waiting for its time, sent, given up on, or no longer wanted. */
export const ALERT_NOTICE_STATES = ['due', 'sent', 'failed', 'cancelled'] as const;
export type AlertNoticeState = (typeof ALERT_NOTICE_STATES)[number];

/** The ways an alert reaches an agency (F7-06). */
export const ALERT_CHANNELS = ['email', 'slack'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** The members who can be on one project's alert list at most: the seats of the largest plan and more. */
export const ALERT_MAX_RECIPIENTS = 50;

/**
 * The `ops_flags` key that turns alerts on for every workspace. They stay off until the founders have
 * read the false-alarm replay (step 14, acceptance criterion 9).
 */
export const ALERTS_ON_FLAG = 'client_alerts_on';

/** What Slack tells us when a workspace takes our access back: the app was removed, or its token revoked. */
export const SLACK_LOST_REASONS = ['app_uninstalled', 'tokens_revoked'] as const;
export type SlackLostReason = (typeof SLACK_LOST_REASONS)[number];

/** One such message, as the pingback service hands it to the worker (section 4.7). */
export interface SlackLost {
  /** Slack's id of the workspace. */
  readonly team: string;
  readonly reason: SlackLostReason;
  /** ISO 8601 in UTC, as Slack has it. */
  readonly at: string;
}

// Quiet hours --------------------------------------------------------------------------------------

/** Quiet hours end at 9:00 on the recipient's clock, when reports go out too (F7-05, section 4.7). */
export const QUIET_UNTIL_HOUR = REPORT_SEND_HOUR;

/** The hours quiet hours can start at; the project's setting is one of them, or none. */
export const QUIET_FROM_HOURS = [18, 19, 20, 21, 22, 23] as const;
export const DEFAULT_QUIET_FROM = 21;

/** The day it is on a zone's clocks, `YYYY-MM-DD`. */
export function zonedDay(at: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

/**
 * When an alert may reach somebody whose clock is `zone`'s: at once, or at the next 9:00 when it lands
 * in quiet hours (a check that finishes at 2 a.m. waits until the morning).
 */
export function afterQuietHours(at: Date, quietFrom: number | null, zone: string): Date {
  if (quietFrom === null) return at;
  const day = zonedDay(at, zone);
  const morning = zonedTime(day, QUIET_UNTIL_HOUR, zone);
  if (at < morning) return morning;
  if (at >= zonedTime(day, quietFrom, zone)) return zonedTime(addDays(day, 1), QUIET_UNTIL_HOUR, zone);
  return at;
}

/**
 * The clock of a workspace's people until they set their own: that of the country it is billed in, when
 * that is one we serve, or of the project's market.
 */
export function workspaceTimeZone(billingCountry: string | null, market: Market): string {
  const country = billingCountry === 'GB' ? 'UK' : billingCountry;
  return MARKET_TIME_ZONES[
    country !== null && Object.hasOwn(MARKET_TIME_ZONES, country) ? (country as Market) : market
  ];
}
