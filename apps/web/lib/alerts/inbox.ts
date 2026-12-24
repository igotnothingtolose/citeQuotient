import { alertWords, readFinding, type AlertLink } from '@cq/alerts';
import { plural } from '@cq/audit';
import {
  ALERT_GONE_CHECKS,
  ALERT_RULE_LABELS,
  type AlertClosing,
  type AlertRule,
  type AlertTelling,
} from '@cq/core';
import { failureWords } from '@cq/slack';
import { formatDay } from '../format';
import type { InboxAlert, Notice } from './reads';

/*
 * The inbox in words (step 14; F7-11): what each alert says, whom it was told, why it is closed, and what
 * can be done about it. An alert reads as its message did, because both come from `alertWords` (S14-01).
 */

/** A project as its alerts name it. */
export interface InboxProject {
  readonly id: string;
  readonly name: string;
  /** Until when it is muted, while it is. */
  readonly mutedUntil: string | null;
  /** Nobody is on its list and it has no channel, so nobody is told. */
  readonly unheard: boolean;
}

/** A part of the line that says who was told; `at` is a moment for the reader's own clock to show. */
export interface ToldPart {
  readonly text: string;
  readonly at: string | null;
}

/** Something to open; a quiet one stands back beside the buttons that decide. */
export interface CardLink extends AlertLink {
  readonly quiet: boolean;
}

export interface AlertCard {
  readonly id: string;
  readonly rule: AlertRule;
  readonly title: string;
  /** "Corvana CRM"; "All projects" for an engine's note. */
  readonly whose: string;
  readonly project: InboxProject | null;
  readonly open: boolean;
  readonly openedAt: string;
  /** "10 Dec": the last check that found it again. */
  readonly seenAgain: string | null;
  readonly text: string;
  readonly ask: string | null;
  readonly told: readonly ToldPart[];
  /** "Closed 19 Nov: not seen in 3 checks"; null while it is open, and for a note. */
  readonly closed: string | null;
  readonly links: readonly CardLink[];
  /** A new brand still to be decided on, with the tracked brand its name or site points to. */
  readonly brand: { readonly name: string; readonly partOf: BrandName | null } | null;
}

interface BrandName {
  readonly id: string;
  readonly name: string;
}

export interface InboxContext {
  readonly workspace: string;
  readonly projects: ReadonlyMap<string, InboxProject>;
  /** The workspace's people, by id. */
  readonly people: ReadonlyMap<string, string>;
  readonly notices: ReadonlyMap<string, readonly Notice[]>;
  readonly now: Date;
}

const CLOSED_WORDS: Readonly<Record<Exclude<AlertClosing, 'note'>, string>> = {
  rival_added: 'added as a rival',
  alias_added: 'merged into a brand you track',
  name_ignored: 'the name is ignored',
  facts_updated: 'the facts sheet was changed',
  rule_off: 'the rule was turned off',
  recovered: 'back within its normal swing',
  new_level: 'this is its usual level now',
  not_seen: `not seen in ${ALERT_GONE_CHECKS} checks`,
  not_comparable: 'its prompts changed, so there is nothing to compare it with',
};

function closedWords(alert: InboxAlert, { people, now }: InboxContext): string | null {
  const { closed_at, closing, closed_by } = alert;
  if (closed_at === null || closing === null || closing === 'note') return null;
  const who = closed_by === null ? undefined : people.get(closed_by);
  return `Closed ${formatDay(closed_at, now)}${who ? ` by ${who}` : ''}: ${CLOSED_WORDS[closing]}`;
}

/** The UTC day of the last check that found it, when that is later than the day it was opened. */
const seenAgainOn = (alert: InboxAlert): string | null =>
  alert.seen_on > alert.opened_at.slice(0, 10) ? alert.seen_on : null;

/** How its last message told it. A closed alert reads as it did at first: it does not "still" stand. */
function tellingOf(alert: InboxAlert, notices: readonly Notice[]): AlertTelling {
  if (alert.closed_at !== null) return 'new';
  const last = notices.find((notice) => notice.told_on === alert.seen_on);
  return last?.told ?? (seenAgainOn(alert) === null ? 'new' : 'still');
}

/** "Slack #client-corvana and email to 2 people". */
function placesWords(notices: readonly Notice[]): string {
  const channels = [...new Set(notices.flatMap((notice) => notice.slack_channel_name ?? []))];
  const people = new Set(notices.flatMap((notice) => notice.user_id ?? [])).size;
  const slack = channels.length === 0 ? null : `Slack ${channels.map((name) => `#${name}`).join(', ')}`;
  const email =
    people === 0 ? null : `${slack === null ? 'Email' : 'email'} to ${plural(people, 'person', 'people')}`;
  return [slack, email].filter(Boolean).join(' and ');
}

/** Whom the alert was told the last time, or why nobody was. */
function toldParts(
  notices: readonly Notice[],
  project: InboxProject | null,
  { now }: InboxContext,
): ToldPart[] {
  const lastDay = notices
    .map((notice) => notice.told_on)
    .sort()
    .at(-1);
  const last = notices.filter((notice) => notice.told_on === lastDay);
  const sent = last.filter((notice) => notice.state === 'sent');
  const due = last.filter((notice) => notice.state === 'due');
  const parts: ToldPart[] = sent.length === 0 ? [] : [{ text: placesWords(sent), at: null }];
  if (due.length > 0) {
    const from = due.map((notice) => notice.due_at).sort()[0]!;
    parts.push(
      Date.parse(from) > now.getTime()
        ? { text: `${placesWords(due)}, waiting until`, at: from }
        : { text: `${placesWords(due)}, on its way`, at: null },
    );
  }
  const refusals = new Map<string, Notice[]>();
  for (const notice of last)
    if (notice.state === 'failed') {
      const why = notice.failure ?? 'it could not be sent';
      refusals.set(why, [...(refusals.get(why) ?? []), notice]);
    }
  for (const [why, those] of refusals)
    parts.push({ text: `Not sent (${placesWords(those)}): ${why}`, at: null });
  const instead = last.find((notice) => notice.slack_failure !== null)?.slack_failure;
  if (instead) parts.push({ text: `By email because ${failureWords(instead)}`, at: null });
  if (parts.length > 0) return parts;
  if (project?.mutedUntil) return [{ text: 'In the inbox only: the project is muted', at: null }];
  if (project?.unheard) return [{ text: 'In the inbox only: nobody is on the project’s list', at: null }];
  return [{ text: 'In the inbox only', at: null }];
}

/**
 * What can be opened from a card, as the prototype has it: a drop's evidence always, the others' while
 * something is to be done. The place that decides comes before the evidence for a wrong fact.
 */
function linksOf(rule: AlertRule, links: readonly AlertLink[], open: boolean): CardLink[] {
  if (rule === 'sov_drop') return links.map((link, index) => ({ ...link, quiet: index > 0 }));
  if (rule === 'engine_changed') return links.map((link) => ({ ...link, quiet: true }));
  if (!open) return [];
  if (rule === 'wrong_fact')
    return [...links].reverse().map((link, index) => ({ ...link, quiet: index > 0 }));
  // Beside the two buttons that add or merge it, the queue has the other ways to decide.
  return links.map((link, index) => ({
    ...link,
    label: index === links.length - 1 ? 'Other choices' : link.label,
    quiet: true,
  }));
}

/** One alert as the inbox shows it. */
export function alertCard(alert: InboxAlert, context: InboxContext): AlertCard {
  const { workspace, projects, notices: all, now } = context;
  const project = alert.project_id === null ? null : (projects.get(alert.project_id) ?? null);
  const notices = all.get(alert.id) ?? [];
  const open = alert.closed_at === null;
  const finding = readFinding(alert.rule, alert.key, alert.facts);
  const words = finding && alertWords(finding, { workspace, project }, tellingOf(alert, notices));
  const again = seenAgainOn(alert);
  return {
    id: alert.id,
    rule: alert.rule,
    title: ALERT_RULE_LABELS[alert.rule],
    whose: project?.name ?? 'All projects',
    project,
    open,
    openedAt: alert.opened_at,
    seenAgain: again === null ? null : formatDay(again, now),
    text: words
      ? `${words.head}: ${words.text}`
      : 'The numbers of this alert can’t be read any more, so there is nothing to show.',
    ask: open ? (words?.ask ?? null) : null,
    told: toldParts(notices, project, context),
    closed: closedWords(alert, context),
    links: words ? linksOf(alert.rule, words.links, open) : [],
    brand:
      open && finding?.rule === 'new_rival'
        ? {
            name: finding.facts.name,
            partOf: finding.facts.part_of && {
              id: finding.facts.part_of.brand_id,
              name: finding.facts.part_of.name,
            },
          }
        : null,
  };
}

/** An open alert on the all-clients screen: "Share-of-voice drop · Corvana CRM", and what it says. */
export interface AttentionLine {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

export function attentionLine(
  alert: InboxAlert,
  workspace: string,
  names: ReadonlyMap<string, string>,
): AttentionLine {
  const name = alert.project_id === null ? 'All projects' : (names.get(alert.project_id) ?? 'A project');
  const project = alert.project_id === null ? null : { id: alert.project_id, name };
  const finding = readFinding(alert.rule, alert.key, alert.facts);
  const words =
    finding && alertWords(finding, { workspace, project }, seenAgainOn(alert) === null ? 'new' : 'still');
  return {
    id: alert.id,
    title: `${ALERT_RULE_LABELS[alert.rule]} · ${name}`,
    text: words ? [`${words.head}: ${words.text}`, words.ask].filter(Boolean).join(' ') : '',
  };
}
