import {
  ENGINES,
  ENGINE_LABELS,
  FIX_STATUS_LABELS,
  FIX_TYPE_LABELS,
  METRIC_STATE_LABELS,
  NOT_PROOF,
  VERDICT_LABELS,
  VERDICT_NEEDS,
  evidenceWords,
  formatCount,
  formatPercent,
  isOpenFix,
  measuredUntil,
  targetPresence,
  type Engine,
  type FixEvidence,
  type FixStatus,
  type StoredCell,
} from '@cq/core';
import { readFixEvidence } from '@cq/source-gaps/stored';
import { formatDate, formatDay } from '../format';
import type { PromptRow } from '../supabase/database';
import { answersHref } from '../tracking/filters';
import { listed } from '../tracking/overview';
import { promptHistories } from '../workspaces/projects';
import { ownerValue, type Question } from './fix-choices';
import { modelsWords } from './gaps';
import type { FixOfList, TargetOfFix } from './reads';

/*
 * The fix list in words (step 12 sections 4.5 and 4.7; F5-09, F5-11, F5-12): pure functions over what
 * the database holds, so the page and its tests agree. Every number is the metric layer's (SP-34), and
 * a change on a fix's questions never claims that the fix caused it.
 */

/** The project's questions as they are asked now, in the order the prompts table shows. */
export const questionsOf = (versions: readonly PromptRow[]): Question[] =>
  promptHistories(versions).map(({ current }) => ({
    id: current.id,
    text: current.text,
    branded: current.is_branded,
    paused: current.status === 'paused',
    schedule: current.schedule,
  }));

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

// Target questions ----------------------------------------------------------------------------------

/** The engines all of a fix's questions share, in the usual order; null when that is every engine, or none. */
export function sharedEngines(targets: readonly Pick<TargetOfFix, 'engines'>[]): Engine[] | null {
  const [first, ...rest] = targets.map(({ engines }) =>
    ENGINES.filter((engine) => engines?.includes(engine)),
  );
  if (!first || first.length === 0) return null;
  return rest.every((engines) => engines.join() === first.join()) ? first : null;
}

const enginesWords = (engines: readonly Engine[]): string =>
  listed(engines.map((engine) => ENGINE_LABELS[engine]));

/** How many questions a fix targets: "6", or "All 14 on ChatGPT" when only one engine is meant. */
export function targetWords(targets: readonly TargetOfFix[], questions: readonly Question[]): string {
  const count = formatCount(targets.length);
  const engines = sharedEngines(targets);
  if (engines === null) return count;
  const ids = new Set(targets.map((target) => target.prompt_id));
  const headline = questions.filter((question) => !question.branded && !question.paused);
  const all = targets.length === headline.length && headline.every((question) => ids.has(question.id));
  return `${all ? 'All ' : ''}${count} on ${enginesWords(engines)}`;
}

// Owners --------------------------------------------------------------------------------------------

/** Somebody in the workspace, by name alone. */
export interface Person {
  readonly id: string;
  readonly name: string;
}

/** An owner who can no longer open the workspace: their name is not shown to its members any more. */
const GONE = 'Somebody no longer on the team';

/** Who does a fix: "Agency content lead", "Priya Shah", or both (F5-09). */
export const ownerWords = (
  { owner_role: role, owner_id: id }: Pick<FixOfList, 'owner_role' | 'owner_id'>,
  people: readonly Person[],
): string =>
  [role, id === null ? null : (people.find((person) => person.id === id)?.name ?? GONE)]
    .filter((part) => part !== null)
    .join(' · ') || 'Unassigned';

// Where a fix stands --------------------------------------------------------------------------------

/** The last day a fix's questions are watched, and whether that day has passed (F5-11). */
export function watched(fix: Pick<FixOfList, 'done_at'>, now: Date): { until: string; over: boolean } | null {
  if (fix.done_at === null) return null;
  const until = measuredUntil(new Date(fix.done_at));
  return { until, over: dayOf(now) > until };
}

/** The answers were enough to say whether the questions moved. */
const hasVerdict = (evidence: FixEvidence | null): evidence is FixEvidence =>
  evidence?.verdict === 'real_change' || evidence?.verdict === 'within_normal_swing';

/** What stands under a fix's status: "Measuring until 20 Dec", "Confirmed 13 Nov". */
function statusNote(fix: FixOfList, evidence: FixEvidence | null, now: Date): string | null {
  if (fix.status === 'won' && fix.won_at !== null) return `Confirmed ${formatDay(fix.won_at, now)}`;
  const watch = fix.status === 'done' ? watched(fix, now) : null;
  if (!watch) return null;
  if (!watch.over) return `Measuring until ${formatDay(watch.until, now)}`;
  return `Measured: ${hasVerdict(evidence) ? VERDICT_LABELS[evidence.verdict] : 'no verdict'}`;
}

/** A fix a person or a site check added this recently, and nobody has started, is marked "New". */
const NEW_FOR_DAYS = 7;

export interface FixLine {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly low: boolean;
  readonly isNew: boolean;
  readonly targets: string;
  readonly owner: string;
  /** What the owner menu shows as chosen. */
  readonly ownerValue: string;
  readonly status: FixStatus;
  readonly statusNote: string | null;
  /** Its questions are being watched now. */
  readonly measuring: boolean;
  /** The evidence supports "Won", so a person can say so without a note (F5-11). */
  readonly supported: boolean;
  /** "20 Dec"; null without a date, and once it is won. */
  readonly due: string | null;
}

/** A won fix is closed: when it was due matters no more. */
const isDue = (fix: FixOfList): fix is FixOfList & { due_on: string } =>
  fix.due_on !== null && fix.status !== 'won';

const STANDING: Readonly<Record<FixStatus, number>> = { in_progress: 0, todo: 1, done: 2, won: 3 };

/** What is under way first, then what is to do, by its due date; then what is done, the latest first. */
function inOrder(a: FixOfList, b: FixOfList): number {
  const latest = (one: string | null, other: string | null): number =>
    (other ?? '').localeCompare(one ?? '') || a.id.localeCompare(b.id);
  if (a.status !== b.status) return STANDING[a.status] - STANDING[b.status];
  if (a.status === 'won') return latest(a.won_at, b.won_at);
  if (a.status === 'done') return latest(a.done_at, b.done_at);
  return (
    Number(a.priority === 'low') - Number(b.priority === 'low') ||
    (a.due_on ?? '9999').localeCompare(b.due_on ?? '9999') ||
    latest(a.created_at, b.created_at)
  );
}

export interface FixList {
  readonly lines: readonly FixLine[];
  readonly open: number;
  readonly suggestions: readonly Suggestion[];
}

/** "Mark it as Won?": the change on a done fix's questions was beyond normal swing, and up (F5-11). */
export interface Suggestion {
  readonly id: string;
  readonly title: string;
  /** What moved, and that it proves nothing about why. */
  readonly text: string;
}

export function fixList(
  fixes: readonly FixOfList[],
  { targets, questions, people, now }: FixContext,
): FixList {
  const of = targetsByFix(targets);
  const ordered = [...fixes].sort(inOrder);
  return {
    open: fixes.filter(({ status }) => isOpenFix(status)).length,
    lines: ordered.map((fix) => ({
      id: fix.id,
      title: fix.title,
      type: FIX_TYPE_LABELS[fix.type],
      low: fix.priority === 'low',
      isNew: fix.status === 'todo' && now.getTime() - Date.parse(fix.created_at) < NEW_FOR_DAYS * 86_400_000,
      targets: targetWords(of.get(fix.id) ?? [], questions),
      owner: ownerWords(fix, people),
      ownerValue: ownerValue({ role: fix.owner_role, person: fix.owner_id }, people),
      status: fix.status,
      statusNote: statusNote(fix, readFixEvidence(fix.evidence), now),
      measuring: fix.status === 'done' && watched(fix, now)?.over === false,
      supported: fix.won_supported,
      due: isDue(fix) ? formatDay(fix.due_on, now) : null,
    })),
    suggestions: ordered.flatMap((fix) => {
      const evidence = readFixEvidence(fix.evidence);
      const weeks = evidence?.after.weeks ?? 0;
      if (fix.status !== 'done' || !fix.won_supported || !evidence) return [];
      // "Not yet" holds until another week of answers is in.
      if (fix.dismissed_weeks !== null && weeks <= fix.dismissed_weeks) return [];
      const text = evidenceWords(
        evidence,
        counted(of.get(fix.id) ?? [], questions).length,
        watched(fix, now)?.over,
      );
      return [{ id: fix.id, title: fix.title, text: `${text} ${NOT_PROOF}` }];
    }),
  };
}

export interface FixContext {
  readonly targets: readonly TargetOfFix[];
  readonly questions: readonly Question[];
  readonly people: readonly Person[];
  readonly now: Date;
}

export function targetsByFix(targets: readonly TargetOfFix[]): Map<string, TargetOfFix[]> {
  const of = new Map<string, TargetOfFix[]>();
  for (const target of targets) of.set(target.fix_id, [...(of.get(target.fix_id) ?? []), target]);
  return of;
}

/** The questions whose answers count: the branded ones name the client themselves (F2-04). */
function counted(targets: readonly TargetOfFix[], questions: readonly Question[]): Question[] {
  const ids = new Set(targets.map((target) => target.prompt_id));
  return questions.filter((question) => ids.has(question.id) && !question.branded);
}

// One fix, open --------------------------------------------------------------------------------------

export interface QuestionLine {
  readonly id: string;
  readonly text: string;
  readonly href: string;
  readonly branded: boolean;
  readonly paused: boolean;
  /** Which engines, when it is not all of them: "on ChatGPT". */
  readonly engines: string | null;
}

/** A fix's questions, each with the way to its latest answers. */
export function questionLines(
  base: string,
  targets: readonly TargetOfFix[],
  questions: readonly Question[],
): QuestionLine[] {
  const engines = new Map(targets.map((target) => [target.prompt_id, target.engines]));
  return questions
    .filter((question) => engines.has(question.id))
    .map(({ id, text, branded, paused }) => {
      const on = sharedEngines([{ engines: engines.get(id) ?? null }]);
      return {
        id,
        text,
        branded,
        paused,
        href: answersHref(base, {
          prompt: id,
          branded,
          engine: on?.length === 1 ? on[0]! : null,
        }),
        engines: on === null ? null : `on ${enginesWords(on)}`,
      };
    });
}

export interface PresenceWords {
  readonly text: string;
  /** What the count rests on (DR-02); null when there is no count. */
  readonly basis: string | null;
}

/** How often the client is named on a fix's questions in the latest check: runs, coverage and models. */
export function presenceWords(
  cells: readonly StoredCell[],
  targets: readonly TargetOfFix[],
  questions: readonly Question[],
  client: { readonly id: string; readonly short: string },
): PresenceWords | null {
  if (targets.length === 0) return null;
  const asked = counted(targets, questions);
  if (asked.length === 0)
    return {
      text: `These questions name ${client.short} themselves, so nothing is counted on them.`,
      basis: null,
    };
  const value = targetPresence(cells, targets, client.id);
  const checked = new Set(cells.map((cell) => cell.prompt_id));
  const seen = asked.filter((question) => checked.has(question.id)).length;
  if (value.value === null) {
    const why =
      seen === 0 || value.state === null || value.state === 'not_checked'
        ? 'These questions have not been checked yet.'
        : `No runs to count on these questions in the latest check (${METRIC_STATE_LABELS[value.state]}).`;
    return { text: why, basis: null };
  }
  const models = modelsWords(value);
  return {
    text: `${client.short} is named in ${formatCount(value.numerator ?? 0)} of ${formatCount(value.denominator ?? 0)} runs on these questions in the latest check (${formatPercent(value.value)}).`,
    basis: [
      `${formatCount(value.n_valid)} valid answers of ${formatCount(value.n_requested)}`,
      ...(seen < asked.length
        ? [`${formatCount(seen)} of ${formatCount(asked.length)} questions checked`]
        : []),
      ...(models === '' ? [] : [models]),
    ].join(' · '),
  };
}

/** The before and after of a fix that is done, or that it is still being measured (F5-11, F5-12). */
export interface EvidenceView {
  readonly tone: 'acc' | 'warn' | 'plain';
  readonly icon: 'trendup' | 'trenddown' | 'clock' | 'info';
  readonly title: string;
  readonly text: string;
  /** The test behind a verdict, z with the design effect: "2.82". */
  readonly zEff: string | null;
  /** What the change does not prove, and whether more answers are to come. */
  readonly notes: readonly string[];
}

const plainView = (icon: 'clock' | 'info', title: string, text: string): EvidenceView => ({
  tone: 'plain',
  icon,
  title,
  text,
  zEff: null,
  notes: [],
});

export function evidenceView(
  fix: Pick<FixOfList, 'done_at' | 'evidence'>,
  targets: readonly TargetOfFix[],
  questions: readonly Question[],
  now: Date,
): EvidenceView | null {
  const watch = watched(fix, now);
  if (!watch) return null;
  const count = counted(targets, questions).length;
  if (count === 0)
    return plainView(
      'info',
      'Nothing to measure.',
      targets.length === 0
        ? 'This fix has no target questions, so no answer can show whether it helped.'
        : 'Its target questions name the client themselves, and those are not counted.',
    );
  const evidence = readFixEvidence(fix.evidence);
  const until = formatDate(watch.until);
  if (!hasVerdict(evidence)) {
    const known = evidence ? evidenceWords(evidence, count, watch.over) : null;
    return watch.over
      ? plainView('info', `Measured until ${until}.`, known ?? 'The last weeks are still being counted.')
      : plainView('clock', `Measuring until ${until}.`, known ?? VERDICT_NEEDS);
  }
  const real = evidence.verdict === 'real_change';
  const rose = (evidence.delta ?? 0) > 0;
  return {
    tone: !real ? 'plain' : rose ? 'acc' : 'warn',
    icon: !real ? 'info' : rose ? 'trendup' : 'trenddown',
    title: `Before and after: ${VERDICT_LABELS[evidence.verdict]}.`,
    text: evidenceWords(evidence, count, watch.over),
    zEff: evidence.z_eff === null ? null : evidence.z_eff.toFixed(2),
    notes: [...(real ? [NOT_PROOF] : []), ...(watch.over ? [] : [`Measuring goes on until ${until}.`])],
  };
}

/** Where a fix's answers are: those that cite its page, else those of its first question (F5-09). */
export function answersOfFix(
  base: string,
  page: { readonly id: string; readonly answers: number } | null,
  lines: readonly QuestionLine[],
): string | null {
  if (page && page.answers > 0) return answersHref(base, { source: page.id });
  return lines[0]?.href ?? null;
}

/** "Priya Shah · In progress · due 20 Dec 2026", under a fix's title. */
export const fixSub = (fix: FixOfList, people: readonly Person[]): string =>
  [
    ownerWords(fix, people),
    FIX_STATUS_LABELS[fix.status],
    ...(isDue(fix) ? [`due ${formatDate(fix.due_on)}`] : []),
  ].join(' · ');
