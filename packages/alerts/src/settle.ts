import {
  ALERT_COOL_DOWN_DAYS,
  ALERT_GONE_CHECKS,
  NEW_BRAND_SHARE,
  NEW_RIVAL_PREVIOUS_WEEKS,
  SOV_DROP_MIN_POINTS,
  dayStart,
  type AlertClosing,
  type AlertTelling,
  type SwitchedRule,
} from '@cq/core';
import { engineOf, type EngineChangedFacts, type Finding } from './finding';
import type { Verdict } from './judge';

/**
 * What becomes of a check's findings beside the alerts a project already has (F7-05): which are told,
 * which are known already, and which alerts are over. One alert is one key: the same rule on the same
 * series, name or claim.
 */

export interface KnownAlert {
  /** As it was last seen. */
  readonly finding: Finding;
  readonly open: boolean;
  /** The check it was last told for, and what was told; null while it has only been in the inbox. */
  readonly told: { readonly on: string; readonly finding: Finding } | null;
  /** Checks in a row that could have found it again and did not. */
  readonly quiet_checks: number;
}

export interface Settlement {
  /** Found now: opened, or kept open, with today's figures. `told` is null when nobody is written to. */
  readonly found: readonly { readonly finding: Finding; readonly told: AlertTelling | null }[];
  /** Not found this time, and not gone yet. */
  readonly quiet: readonly { readonly key: string; readonly quiet_checks: number }[];
  readonly closed: readonly { readonly key: string; readonly reason: AlertClosing }[];
}

const DAY_MS = 86_400_000;
const EPSILON = 1e-9;
const daysSince = (from: string, to: string): number =>
  (dayStart(to).getTime() - dayStart(from).getTime()) / DAY_MS;

/**
 * Whether an alert is worse than when it was last told: the share of voice 3 more points down, the
 * claim made on more questions, the new brand in 2% more of the answers. The bars are the rules' own.
 * A week's figures are never set against a day's.
 */
export function isWorse(now: Finding, told: Finding): boolean {
  if (now.facts.cadence !== told.facts.cadence) return false;
  if (now.rule === 'sov_drop' && told.rule === 'sov_drop')
    return told.facts.now - now.facts.now >= SOV_DROP_MIN_POINTS - EPSILON;
  if (now.rule === 'wrong_fact' && told.rule === 'wrong_fact') return now.facts.prompts > told.facts.prompts;
  if (now.rule === 'new_rival' && told.rule === 'new_rival')
    return (
      now.facts.answers / now.facts.valid - told.facts.answers / told.facts.valid >= NEW_BRAND_SHARE - EPSILON
    );
  return false;
}

/**
 * Whether and how to tell it. Days are counted between checks, not between messages, so a weekly check
 * that finishes an hour later than the last one is still 7 days after it, and within the 7 days.
 */
export function tellingOf(finding: Finding, known: KnownAlert | undefined): AlertTelling | null {
  const told = known?.told;
  if (!told) return 'new';
  if (isWorse(finding, told.finding)) return 'worse';
  const days = daysSince(told.on, finding.facts.on);
  // A brand is new once: it waits in the inbox, and is new again only after 4 quiet weeks (F7-03).
  if (finding.rule === 'new_rival') return known.open || days <= NEW_RIVAL_PREVIOUS_WEEKS * 7 ? null : 'new';
  if (days <= ALERT_COOL_DOWN_DAYS) return null;
  return known.open ? 'still' : 'new';
}

export function settle(input: {
  readonly verdict: Verdict;
  readonly known: readonly KnownAlert[];
  readonly rules: Readonly<Record<SwitchedRule, boolean>>;
  /** A muted project's alerts wait in the inbox; those still there afterwards are told then (F7-05). */
  readonly muted: boolean;
}): Settlement {
  const { verdict } = input;
  const known = new Map(input.known.map((alert) => [alert.finding.key, alert]));
  const found = verdict.findings.map((finding) => ({
    finding,
    told: input.muted ? null : tellingOf(finding, known.get(finding.key)),
  }));
  const again = new Set(found.map(({ finding }) => finding.key));
  const quiet: { key: string; quiet_checks: number }[] = [];
  const closed: { key: string; reason: AlertClosing }[] = [];

  for (const alert of input.known) {
    const { finding } = alert;
    const { key } = finding;
    if (!alert.open || again.has(key) || finding.rule === 'engine_changed') continue;
    if (!input.rules[finding.rule]) {
      closed.push({ key, reason: 'rule_off' });
      continue;
    }
    if (finding.rule === 'sov_drop') {
      const reason = dropOver(alert, verdict);
      if (reason) closed.push({ key, reason });
      continue;
    }
    if (finding.rule === 'new_rival') {
      if (verdict.queued === null) continue;
      const still = verdict.queued.find((name) => name.key === key);
      if (still) {
        // An answer that names it was looked up when it was new, and is its evidence still.
        const facts = { ...still.facts, link_id: still.facts.link_id ?? finding.facts.link_id };
        found.push({ finding: { rule: 'new_rival', key, facts }, told: null });
        continue;
      }
    } else if (finding.facts.cadence !== verdict.cadence || !verdict.heard.has(finding.facts.engine)) {
      // Another kind of question raised it, or its engine did not answer: nothing learnt either way.
      continue;
    }
    const checks = alert.quiet_checks + 1;
    if (checks >= ALERT_GONE_CHECKS) closed.push({ key, reason: 'not_seen' });
    else quiet.push({ key, quiet_checks: checks });
  }
  return { found, quiet, closed };
}

/**
 * Why a share-of-voice alert is over, at the first later check of its series that was judged and does
 * not fire: back within its normal swing, or lower for long enough to be the usual level now. When the
 * prompts changed there is nothing left to compare it with. Null while nothing can be said.
 */
function dropOver(alert: KnownAlert, verdict: Verdict): AlertClosing | null {
  const { finding } = alert;
  if (finding.rule !== 'sov_drop' || finding.facts.cadence !== verdict.cadence) return null;
  const series = verdict.series.find(({ engine }) => engine === engineOf(finding));
  if (series?.outcome === 'learning') return 'not_comparable';
  if (series?.outcome !== 'no_alert') return null;
  const first = alert.told?.finding.rule === 'sov_drop' ? alert.told.finding.facts : finding.facts;
  const margin = Math.max(first.swing, SOV_DROP_MIN_POINTS);
  return (series.judgement.drop.x ?? 0) > first.before - margin ? 'recovered' : 'new_level';
}

/**
 * An engine's change is one note for the whole agency, however many projects it was held for (F7-09):
 * the projects are added to it, and it is told once in 7 days.
 */
export function settleNote(
  finding: Finding<'engine_changed'>,
  known: KnownAlert | undefined,
): { readonly finding: Finding<'engine_changed'>; readonly told: AlertTelling | null } {
  const last = known?.finding.rule === 'engine_changed' ? known.finding : null;
  if (!last || daysSince(last.facts.on, finding.facts.on) > ALERT_COOL_DOWN_DAYS)
    return { finding, told: 'new' };
  return { finding: { ...finding, facts: mergedNote(last.facts, finding.facts) }, told: null };
}

function mergedNote(first: EngineChangedFacts, next: EngineChangedFacts): EngineChangedFacts {
  const projects = new Map([...first.projects, ...next.projects].map((project) => [project.id, project]));
  const [one, other] = [first.moved ?? next.moved, next.moved ?? first.moved];
  return {
    ...first,
    model: first.model ?? next.model,
    moved: one === other ? one : 'mixed',
    projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}
