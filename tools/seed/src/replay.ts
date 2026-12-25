import {
  engineMoves,
  judgeSeries,
  settle,
  type EngineMove,
  type KnownAlert,
  type SeriesVerdict,
  type Settlement,
  type SovReading,
  type Verdict,
} from '@cq/alerts';
import {
  ENGINES,
  SOV_DROP_MIN_POINTS,
  SOV_DROP_PREVIOUS_CHECKS,
  noiseParamsFrom,
  shareOfVoice,
  type CheckInput,
  type Engine,
  type NoiseEstimate,
  type NoiseParams,
} from '@cq/core';
import {
  addWeeks,
  checksOfWeek,
  computeMetricWeek,
  estimateNoiseFromChecks,
  projectMetricWeeks,
  watchedProject,
  type Db,
  type Pool,
} from '@cq/db/pipeline';
import { judgeStored } from '@cq/worker/alerts';

/*
 * `pnpm alerts:replay --weeks repeat` (step 14 sections 5, 7 and 8; F7-02, F7-10): the weeks of the 4-week
 * repeat put through the alert rules, to see how often they would have spoken while nothing is known to
 * have changed. The founders read it before they switch alerts on. The share-of-voice rule needs 4 checks
 * before the one it judges, so the repeat alone shows little in the order it came: each of its weeks is
 * also judged as if it were the latest, and every tracked brand as if it were the client (S14-40).
 */

/** Weeks of the repeat (step 02 section 4.1): with fewer there is no share of voice to judge. */
export const REPEAT_WEEKS = 4;
/** "About 4.33 checks a month" (step 14 section 4.2). */
const CHECKS_A_MONTH = 52 / 12;

export interface RepeatWeek {
  /** Its Monday. */
  readonly week: string;
  readonly checks: readonly CheckInput[];
}

/** A project's weeks of the repeat, oldest first, and the brands it tracks. */
export interface RepeatProject {
  readonly id: string;
  readonly name: string;
  readonly brands: readonly { readonly id: string; readonly name: string }[];
  readonly weeks: readonly RepeatWeek[];
}

// As if each week were the latest ---------------------------------------------------------------------

/** What the rule says of one brand's series, had this week come after the others. */
export interface ChanceVerdict {
  readonly project: string;
  readonly brand: string;
  readonly week: string;
  readonly series: SeriesVerdict;
}

/** The questions with a complete check in every week, so that like is held against like. */
export function askedEveryWeek(weeks: readonly RepeatWeek[]): ReadonlySet<string> {
  const [first, ...others] = weeks.map(
    ({ checks }) =>
      new Set(
        checks
          .filter((check) => check.status === 'complete' && check.branded !== true)
          .map((check) => check.prompt_id),
      ),
  );
  return new Set([...(first ?? [])].filter((prompt) => others.every((week) => week.has(prompt))));
}

/** One brand's share of voice in a week, question by question, as the metrics job keeps the client's. */
function readingsOf(
  { week, checks }: RepeatWeek,
  questions: ReadonlySet<string>,
  brand: string,
): SovReading[] {
  return checks
    .filter((check) => check.status === 'complete' && questions.has(check.prompt_id))
    .flatMap((check) =>
      [null, ...ENGINES].flatMap((engine) => {
        const answers = check.answers.filter((answer) => engine === null || answer.engine === engine);
        if (answers.length === 0) return [];
        const share = shareOfVoice(answers, brand, { bootstrap: false });
        return [
          {
            prompt_id: check.prompt_id,
            on: week,
            engine,
            mentions: share.numerator ?? 0,
            of: share.denominator ?? 0,
            valid: share.n_valid,
            requested: share.n_requested,
            partial: false,
          },
        ];
      }),
    );
}

/** A week like the mean of these. */
function meanWeek(weeks: readonly (readonly SovReading[])[]): SovReading[] {
  const together = new Map<string, SovReading[]>();
  for (const reading of weeks.flat()) {
    const key = `${reading.prompt_id}|${reading.engine ?? 'all'}`;
    together.set(key, [...(together.get(key) ?? []), reading]);
  }
  return [...together.values()].map((own) => {
    const mean = (of: (reading: SovReading) => number): number =>
      own.reduce((total, reading) => total + of(reading), 0) / own.length;
    return {
      ...own[0]!,
      mentions: mean((reading) => reading.mentions),
      of: mean((reading) => reading.of),
      valid: mean((reading) => reading.valid),
      requested: mean((reading) => reading.requested),
    };
  });
}

/** An engine that changed holds its alerts, which would only make them fewer: it is not looked at here. */
const NOTHING_MOVED = { engines: [], overall: false } as const;

/**
 * Judges each week of a project as if it had come last, once for each of its brands as the client. When
 * nothing changes the weeks can stand in any order, and none of the repeat's questions names a brand, so
 * they are all as fair to one as to another. Of only four weeks three are left to compare with, and one
 * like their mean stands in for the fourth that the rule needs.
 */
export function judgeByChance(project: RepeatProject, noise: NoiseParams): ChanceVerdict[] {
  const [first] = project.weeks;
  if (!first || project.weeks.length < REPEAT_WEEKS) return [];
  const questions = askedEveryWeek(project.weeks);
  return project.brands.flatMap((brand) => {
    const weeks = project.weeks.map((week) => readingsOf(week, questions, brand.id));
    return project.weeks.flatMap(({ week }, at) => {
      const others = weeks.filter((_, index) => index !== at).slice(-SOV_DROP_PREVIOUS_CHECKS);
      const before = others.length < SOV_DROP_PREVIOUS_CHECKS ? [meanWeek(others), ...others] : others;
      return judgeSeries({
        cadence: 'weekly',
        check: addWeeks(first.week, SOV_DROP_PREVIOUS_CHECKS),
        // Only their order counts, so they get the days of five weeks in a row.
        readings: [...before, weeks[at]!].flatMap((readings, index) =>
          readings.map((reading) => ({ ...reading, on: addWeeks(first.week, index) })),
        ),
        noise,
        moves: NOTHING_MOVED,
      }).map((series) => ({ project: project.name, brand: brand.name, week, series }));
    });
  });
}

export interface SeriesCount {
  /** Null: over all engines. */
  readonly engine: Engine | null;
  /** Judgements of a brand that holds the 3 points which the rule asks it to lose. */
  readonly judged: number;
  readonly fired: number;
  /** Judgements of a smaller brand: it can never raise this alert. */
  readonly too_small: number;
  /** Too few answers that week, or a swing that these weeks do not show. */
  readonly not_judged: number;
  /** False alarms to expect in a month; null when nothing was judged. */
  readonly a_month: number | null;
}

export interface ChanceCount {
  readonly series: readonly SeriesCount[];
  /** The same for a project's five series together; null when one of them was never judged. */
  readonly a_month: number | null;
}

export function countByChance(verdicts: readonly ChanceVerdict[]): ChanceCount {
  const series = [null, ...ENGINES].map((engine): SeriesCount => {
    const own = verdicts.map((verdict) => verdict.series).filter((each) => each.engine === engine);
    const settled = own.filter(({ outcome }) => outcome === 'fires' || outcome === 'no_alert');
    const judged = settled.filter(({ judgement }) => (judgement.drop.mu ?? 0) >= SOV_DROP_MIN_POINTS);
    const fired = judged.filter(({ outcome }) => outcome === 'fires').length;
    return {
      engine,
      judged: judged.length,
      fired,
      too_small: settled.length - judged.length,
      not_judged: own.length - settled.length,
      a_month: judged.length === 0 ? null : CHECKS_A_MONTH * (fired / judged.length),
    };
  });
  return {
    series,
    a_month: series.reduce<number | null>(
      (total, own) => (total === null || own.a_month === null ? null : total + own.a_month),
      0,
    ),
  };
}

// In the order they came ------------------------------------------------------------------------------

/** What the worker would have made of one check. */
export interface ReplayedCheck {
  readonly project: { readonly id: string; readonly name: string };
  readonly week: string;
  readonly verdict: Verdict;
  /** What it would have told, in one message. */
  readonly told: Settlement['found'];
  /** The engines that changed that week, which holds their alerts whether or not one was due (F7-09). */
  readonly moved: readonly EngineMove[];
}

/** The alerts a project has after a check, as the database would keep them. */
function alertsAfter(known: readonly KnownAlert[], { found, quiet, closed }: Settlement): KnownAlert[] {
  const alerts = new Map(known.map((alert) => [alert.finding.key, alert]));
  for (const { finding, told } of found)
    alerts.set(finding.key, {
      finding,
      open: true,
      quiet_checks: 0,
      told: told ? { on: finding.facts.on, finding } : (alerts.get(finding.key)?.told ?? null),
    });
  for (const { key, quiet_checks } of quiet) alerts.set(key, { ...alerts.get(key)!, quiet_checks });
  for (const { key } of closed) alerts.set(key, { ...alerts.get(key)!, open: false });
  return [...alerts.values()];
}

async function replayInOrder(
  db: Db,
  project: RepeatProject & { readonly workspaceId: string },
  noise: NoiseParams,
): Promise<ReplayedCheck[]> {
  const { id: projectId, name, workspaceId } = project;
  const checks: ReplayedCheck[] = [];
  let known: KnownAlert[] = [];
  for (const { week } of project.weeks) {
    const judged = await judgeStored(db, { projectId, workspaceId, cadence: 'weekly', check: week }, noise);
    if (!judged) continue;
    const { input, verdict } = judged;
    const settlement = settle({ verdict, known, rules: input.watched.rules, muted: false });
    known = alertsAfter(known, settlement);
    checks.push({
      project: { id: projectId, name },
      week,
      verdict,
      told: settlement.found.filter(({ told }) => told !== null),
      moved: engineMoves(input.weekRows, week, noise).engines,
    });
  }
  return checks;
}

// Both, from the database ------------------------------------------------------------------------------

export interface Replay {
  /** The Mondays of the repeat's weeks, oldest first. */
  readonly weeks: readonly string[];
  readonly projects: readonly RepeatProject[];
  /** What these weeks say of the noise of share of voice, which is what they were judged by. */
  readonly noise: readonly NoiseEstimate[];
  readonly checks: readonly ReplayedCheck[];
  readonly chance: readonly ChanceVerdict[];
}

/** The weeks of these projects that came after `after` and have a complete check. */
async function repeatProjects(
  db: Db,
  projectIds: readonly string[],
  after: string,
): Promise<(RepeatProject & { readonly workspaceId: string })[]> {
  const projects: (RepeatProject & { readonly workspaceId: string })[] = [];
  for (const id of projectIds) {
    const [row] = await db<{ workspace_id: string }[]>`
      select workspace_id from public.projects where id = ${id}`;
    const watched = await watchedProject(db, id);
    if (!row || !watched?.client) continue;
    const weeks: RepeatWeek[] = [];
    for (const week of await projectMetricWeeks(db, id)) {
      if (week <= after) continue;
      const { checks } = await checksOfWeek(db, id, week);
      if (checks.some((check) => check.status === 'complete')) weeks.push({ week, checks });
    }
    projects.push({
      id,
      workspaceId: row.workspace_id,
      name: watched.project.name,
      brands: [watched.client, ...watched.rivals],
      weeks,
    });
  }
  return projects;
}

const weeksBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / (7 * 86_400_000));

/**
 * Puts every week of these projects after `after` through the rules. Their numbers are computed again with
 * the noise the weeks themselves show, as the metrics job would, so run it where that can be undone.
 */
export async function replayWeeks(
  db: Db,
  { projectIds, after, now }: { projectIds: readonly string[]; after: string; now: Date },
): Promise<Replay> {
  const projects = await repeatProjects(db, projectIds, after);
  const weeks = [...new Set(projects.flatMap((project) => project.weeks.map(({ week }) => week)))].sort();
  const [first, last] = [weeks[0], weeks.at(-1)];
  if (first === undefined || last === undefined || weeks.length < REPEAT_WEEKS)
    return { weeks, projects, noise: [], checks: [], chance: [] };

  const { estimates } = await estimateNoiseFromChecks(db, {
    until: addWeeks(last, 1),
    windowWeeks: weeksBetween(first, last) + 1,
  });
  const noise = noiseParamsFrom(estimates);
  const checks: ReplayedCheck[] = [];
  for (const project of projects) {
    for (const week of await projectMetricWeeks(db, project.id))
      await computeMetricWeek(db, project.id, week, now, noise);
    checks.push(...(await replayInOrder(db, project, noise)));
  }
  return {
    weeks,
    projects,
    noise: estimates.filter(({ metric }) => metric === 'share_of_voice'),
    checks,
    chance: projects.flatMap((project) => judgeByChance(project, noise)),
  };
}

class Undo extends Error {}

/** Does the work in a transaction that is rolled back: the database stays as it was. */
export async function undone<T>(pool: Pool, work: (tx: Db) => Promise<T>): Promise<T> {
  const made: { result?: T } = {};
  try {
    await pool.begin(async (tx) => {
      made.result = await work(tx);
      throw new Undo();
    });
  } catch (error) {
    if (!(error instanceof Undo)) throw error;
  }
  return made.result as T;
}
