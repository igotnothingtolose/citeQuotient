import { alertLine, alertWords, type EngineMove } from '@cq/alerts';
import { ENGINE_NAMES, listWords, plural } from '@cq/audit';
import { formatCount, formatPercent, type Engine } from '@cq/core';
import { longDay } from '@cq/reports';
import { NOISE_ENGINE_ORDER, describeSigma } from './metrics';
import {
  REPEAT_WEEKS,
  askedEveryWeek,
  countByChance,
  type ChanceVerdict,
  type Replay,
  type ReplayedCheck,
  type SeriesCount,
} from './replay';

/*
 * What `pnpm alerts:replay` prints (step 14 section 8, instruction 3): written for the founders, who read
 * it before they switch alerts on. Every rate stands beside the count behind it (DR-02), and what the
 * local database cannot tell is said to be not checked (SP-35).
 */

const seriesName = (engine: Engine | null): string =>
  engine === null ? 'All engines' : ENGINE_NAMES[engine];

/** Why there is nothing to replay yet; null when the repeat's weeks are there. */
export function missingWeeks({ weeks }: Pick<Replay, 'weeks'>): string | null {
  if (weeks.length >= REPEAT_WEEKS) return null;
  const held =
    weeks.length === 0
      ? 'no week of the 4-week repeat'
      : `only ${plural(weeks.length, 'week')} of the 4-week repeat (${listWords(weeks.map(longDay))})`;
  return (
    `The local database holds ${held}, and the rules need all ${REPEAT_WEEKS}. After \`pnpm seed\` and ` +
    '`pnpm import:fixtures`, import each of them with `pnpm import:fixtures --run tools/week1/runs/repeat-week-1` ' +
    '(2, 3 and 4 the same way), then run this again. Nothing was judged.'
  );
}

export function replayLines(replay: Replay): string[] {
  return [...headLines(replay), '', ...orderLines(replay), '', ...chanceLines(replay)];
}

function headLines({ weeks, projects, noise }: Replay): string[] {
  const swing = NOISE_ENGINE_ORDER.flatMap((engine) => {
    const own = noise.find((estimate) => estimate.engine === engine);
    return own ? [`${engine === 'all' ? 'all engines' : ENGINE_NAMES[engine]} ${describeSigma(own)}`] : [];
  });
  return [
    `${plural(weeks.length, 'week')} of the repeat, from ${longDay(weeks[0]!)} to ${longDay(weeks.at(-1)!)}:`,
    ...projects.map((project) => {
      const every = askedEveryWeek(project.weeks).size;
      return `  ${project.name}: ${plural(project.brands.length, 'tracked brand')}, ${
        project.weeks.length < REPEAT_WEEKS
          ? `${plural(project.weeks.length, 'week')} only, so not judged by chance below`
          : `${plural(every, 'question')} answered in full in every week`
      }`;
    }),
    `How much share of voice moved from one week to the next in them (σ): ${swing.join(', ')}.`,
  ];
}

// In the order they came ------------------------------------------------------------------------------

function orderLines({ projects, checks }: Replay): string[] {
  const unread = (what: (check: ReplayedCheck) => boolean): number => checks.filter(what).length;
  const noRivals = unread(({ verdict }) => verdict.queued === null);
  const noFacts = unread(({ verdict }) => verdict.heard.size === 0);
  const moves = checks.flatMap((check) => check.moved.map((move) => moveLine(check, move)));
  return [
    '1. In the order the weeks came, as the worker judges them',
    ...projects.flatMap((project) => {
      const own = checks.filter((check) => check.project.id === project.id);
      const series = own.flatMap(({ verdict }) => verdict.series);
      const judged = series.filter(({ outcome }) => outcome === 'fires' || outcome === 'no_alert').length;
      const told = own.flatMap(({ week, told: messages }) =>
        messages.map(
          ({ finding, told: how }) =>
            `    Week of ${longDay(week)}: ${alertLine(
              alertWords(
                finding,
                { workspace: 'local', project: { id: project.id, name: project.name } },
                how ?? 'new',
              ),
            )}`,
        ),
      );
      return [
        `  ${project.name}: ${judged} of ${plural(series.length, 'share-of-voice series', 'share-of-voice series')} could be judged; ` +
          `it would have been told ${told.length === 0 ? 'nothing.' : `${plural(told.length, 'alert')}:`}`,
        ...told,
      ];
    }),
    ...(noRivals > 0 || noFacts > 0
      ? [
          `  Not checked: new brands in ${noRivals} and wrong facts in ${noFacts} of ${plural(checks.length, 'check')}. ` +
            'The import reads answers without a model, and a new brand needs 4 earlier weeks.',
        ]
      : []),
    ...(moves.length > 0
      ? ['  Engines that changed, which holds their share-of-voice alerts:', ...moves]
      : []),
  ];
}

function moveLine({ project, week }: ReplayedCheck, { engine, model, moved }: EngineMove): string {
  const why = [
    ...(model
      ? [
          `“${model.label}” went from ${formatPercent(model.before, 0)} to ${formatPercent(model.now, 0)} of its answers`,
        ]
      : []),
    ...(moved ? [`every tracked brand moved ${moved} on it`] : []),
  ];
  return `    Week of ${longDay(week)}, ${project.name}: ${ENGINE_NAMES[engine]}, ${listWords(why)}`;
}

// By chance --------------------------------------------------------------------------------------------

function chanceLines({ chance }: Replay): string[] {
  const { series, a_month } = countByChance(chance);
  const sum = (of: (count: SeriesCount) => number): number =>
    series.reduce((total, count) => total + of(count), 0);
  const fired = chance.filter((verdict) => verdict.series.outcome === 'fires');
  const row = (name: string, ...cells: string[]): string =>
    `  ${name.padEnd(22)}${cells.map((cell) => cell.padStart(12)).join('')}`;
  return [
    '2. By chance: each week judged as if it had come last, with every tracked brand in turn as the client',
    '  Nothing is known to have changed over the repeat, so what fires here counts as a false alarm, unless an',
    '  engine that changed explains it. A week is held against the other three, and their mean stands in for the',
    '  fourth check that the rule asks for.',
    row('', 'judged', 'fired', 'a month'),
    ...series.map((count) =>
      row(
        seriesName(count.engine),
        formatCount(count.judged),
        formatCount(count.fired),
        count.a_month?.toFixed(2) ?? 'not judged',
      ),
    ),
    a_month === null
      ? '  One of the series could not be judged at all, so there is no figure for a whole project.'
      : `  False alarms to expect in one project a month: ${a_month.toFixed(2)}. The 2σ band alone would give about ` +
        '0.49 (step 14 section 4.2).',
    `  Left out: ${plural(
      sum((count) => count.too_small),
      'judgement',
    )} of brands with under 3 points, which can never ` +
      `raise this alert, and ${formatCount(sum((count) => count.not_judged))} with too few answers or no measured swing.`,
    ...(fired.length > 0 ? ['  What fired:', ...fired.map(firedLine)] : []),
  ];
}

function firedLine({ project, brand, week, series }: ChanceVerdict): string {
  const { mu, x, band } = series.judgement.drop;
  return (
    `    Week of ${longDay(week)}, ${project}’s questions with ${brand} as the client: ${seriesName(series.engine)} ` +
    `${formatPercent(mu ?? 0)} → ${formatPercent(x ?? 0)}, against a normal swing of ${((band ?? 0) * 100).toFixed(1)} points`
  );
}
