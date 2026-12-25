import {
  DAILY_READING_CHECKS,
  NEW_RIVAL_PREVIOUS_WEEKS,
  PUBLISHER_KINDS,
  addDays,
  dayStart,
  earlierShares,
  mostGained,
  newRivalAlert,
  storedNewBrandCounts,
  weekKey,
  type AlertCadence,
  type Engine,
  type MetricRow,
  type NewBrandCount,
  type NoiseParams,
  type StoredCell,
  type SwitchedRule,
} from '@cq/core';
import type { Finding } from './finding';
import { isDecided, readsLike, type NamedBrand } from './names';
import { byImportance } from './order';
import { engineMoves, judgeSeries, type EngineMove, type SeriesVerdict, type SovReading } from './series';
import { enginesHeard, wrongFactFindings, type ClaimsRead, type SheetLine } from './wrong-facts';

/** One check of a project, and everything the rules read about it (F7-01). */
export interface CheckToJudge {
  readonly project: { readonly id: string; readonly name: string };
  readonly client: { readonly id: string; readonly name: string };
  readonly rivals: readonly { readonly id: string; readonly name: string }[];
  /** Every tracked brand with the names it goes by: the client, its rivals and their products. */
  readonly brands: readonly (NamedBrand & { readonly id: string })[];
  /** Names that somebody ignored: this project's, and the ones ignored everywhere. */
  readonly ignored: readonly string[];
  readonly cadence: AlertCadence;
  /** The check's day; a weekly check's is the Monday of its week. */
  readonly check: string;
  /** The last day it asked something on: what the days between two alerts are counted from. */
  readonly on: string;
  /** Whether the project has prompts of the other kind too, which are judged on their own. */
  readonly both: boolean;
  readonly rules: Readonly<Record<SwitchedRule, boolean>>;
  readonly noise: NoiseParams;
  /** This cadence's prompts, from as far back as the rule looks. */
  readonly readings: readonly SovReading[];
  /**
   * The cells of this check, and those from before the drop: of each prompt's last complete check, or for
   * daily prompts of the one before the first of the two drops in a row.
   */
  readonly cells: readonly StoredCell[];
  readonly cells_before: readonly StoredCell[];
  /** The week's own rows and those of the weeks before. */
  readonly week_rows: readonly MetricRow[];
  /** Whether one of its questions came in partial: some of the answers never came back (F2-20). */
  readonly partial: boolean;
  /** The weeks, this one among them, whose rows read a check that came in partial. */
  readonly partial_weeks: readonly string[];
  /** What the questions say that did not come in partial. */
  readonly claims: readonly ClaimsRead[];
  readonly sheet: readonly SheetLine[];
}

/** What one check says. */
export interface Verdict {
  readonly on: string;
  readonly week: string;
  readonly cadence: AlertCadence;
  /** What the rules found, in the order a message tells it. */
  readonly findings: readonly Finding[];
  /** The five share-of-voice series; empty when no headline question was asked. */
  readonly series: readonly SeriesVerdict[];
  /** Engines that gave too few valid answers: for us to look into, never for the agency (F7-09). */
  readonly thin: readonly Engine[];
  /** The untracked names still in the queue; null when this check cannot tell. */
  readonly queued: readonly { readonly key: string; readonly facts: Finding<'new_rival'>['facts'] }[] | null;
  /** The engines that answered often enough for a claim's absence to count. */
  readonly heard: ReadonlySet<Engine>;
}

export const sovKey = (engine: Engine | null): string => `sov_drop:${engine ?? 'all'}`;
export const engineKey = (engine: Engine): string => `engine_changed:${engine}`;

/**
 * Runs the three rules over one check, whichever are on; what is said of it is decided by `settle`. No
 * alert comes from a check that came in partial (F2-20, S14-43). Share of voice and new names count the
 * questions together, so one such question holds both. Wrong facts are read question by question, so
 * only that one is left out; but no claim is over yet, for it may be in one of the missing answers.
 */
export function judgeCheck(input: CheckToJudge): Verdict {
  const week = weekKey(dayStart(input.check));
  const moves = engineMoves(input.week_rows, week, input.noise);
  // Judged whether or not the rule is on: how much there is to learn, and an engine that stopped
  // answering, are worth knowing either way.
  const series = judgeSeries({
    cadence: input.cadence,
    check: input.check,
    readings: input.readings,
    noise: input.noise,
    moves,
  });
  const found = { on: input.on, week, cadence: input.cadence } as const;

  const drops = (input.rules.sov_drop ? series : []).flatMap((verdict): Finding<'sov_drop'>[] => {
    const { drop, check } = verdict.judgement;
    if (verdict.outcome !== 'fires' || drop.mu === null || drop.x === null) return [];
    return [
      {
        rule: 'sov_drop',
        key: sovKey(verdict.engine),
        facts: {
          ...found,
          engine: verdict.engine,
          before: drop.mu,
          now: drop.x,
          swing: drop.band ?? 0,
          z_eff: drop.test?.z_eff ?? 0,
          mentions: check.tally.x,
          of: check.tally.n,
          prompts: input.both ? input.cadence : null,
          gained: mostGained({
            now: input.cells,
            before: input.cells_before,
            engine: verdict.engine,
            rivals: input.rivals,
          }),
        },
      },
    ];
  });

  const queued = input.rules.new_rival ? queuedNames(input, week, found) : null;
  const rivals = (queued ?? []).flatMap(({ key, facts, fresh }): Finding<'new_rival'>[] =>
    fresh ? [{ rule: 'new_rival', key, facts }] : [],
  );
  const facts = input.rules.wrong_fact
    ? wrongFactFindings({ ...found, client: input.client.name, answers: input.claims, sheet: input.sheet })
    : [];

  return {
    ...found,
    findings: [
      ...drops,
      ...facts,
      ...rivals,
      ...(input.rules.sov_drop ? moves.engines : []).flatMap((move) =>
        engineNote(input, move, series, found),
      ),
    ].sort(byImportance),
    series,
    thin: series.flatMap(({ engine, outcome }) =>
      engine !== null && outcome === 'low_coverage' ? [engine] : [],
    ),
    queued: queued && queued.map(({ key, facts: seen }) => ({ key, facts: seen })),
    heard: input.rules.wrong_fact && !input.partial ? enginesHeard(input.claims) : new Set(),
  };
}

type Found = Pick<Verdict, 'on' | 'week' | 'cadence'>;

/** A publisher's, a shop's or a community's name is no rival; the queue suggests ignoring it. */
const isPublisher = (name: NewBrandCount): boolean =>
  (PUBLISHER_KINDS as readonly string[]).includes(name.site?.kind ?? '');

/**
 * The names in the week's new-brand queue, and which of them are new (F7-03). The queue counts a week's
 * answers together, so the rule runs with the weekly check; for a project of daily prompts alone, from
 * the week's third day on. Null when the week cannot tell yet.
 */
function queuedNames(
  input: CheckToJudge,
  week: string,
  found: Found,
): { key: string; facts: Finding<'new_rival'>['facts']; fresh: boolean }[] | null {
  if (input.cadence === 'daily') {
    const days = new Set(
      input.readings
        .map((reading) => reading.on)
        .filter((on) => on <= input.check && weekKey(dayStart(on)) === week),
    );
    if (input.both || days.size < DAILY_READING_CHECKS) return null;
  }
  const counts = countsOf(input, week);
  if (!counts || counts.valid === 0 || input.partial_weeks.includes(week)) return null;
  // The answers are read again after a decision; until then the week still counts the name.
  return counts.names
    .filter((name) => name.queued && !isPublisher(name) && !isDecided(name.name, input))
    .map((name) => {
      const owner =
        input.brands.find(({ id }) => id === name.counts_for) ??
        input.brands.find(({ id }) => id === name.site?.brand_id) ??
        input.brands.find((brand) => readsLike(name.name, brand));
      return {
        key: `new_rival:${name.key}`,
        fresh: isNew(input, week, name.key),
        facts: {
          ...found,
          name: name.name,
          answers: name.answers,
          valid: counts.valid,
          prompts: name.prompts,
          quiet_weeks: NEW_RIVAL_PREVIOUS_WEEKS,
          part_of: owner ? { brand_id: owner.id, name: owner.name } : null,
          link_id: null,
        },
      };
    });
}

/** What a week's answers said of the names nobody tracks. */
const countsOf = (input: CheckToJudge, week: string) =>
  input.week_rows.filter((row) => row.week === week).flatMap((row) => storedNewBrandCounts(row) ?? [])[0];

/**
 * Whether a name is new this week, after 4 weeks under 1%, or was new in the week before when that one
 * came in partial, so that nobody was told (S14-43).
 */
function isNew(input: CheckToJudge, week: string, key: string): boolean {
  const name = countsOf(input, week)?.names.find((each) => each.key === key);
  if (!name) return false;
  const before = addDays(week, -7);
  return (
    newRivalAlert(name, earlierShares(input.week_rows, week, key)) ||
    (input.partial_weeks.includes(before) && isNew(input, before, key))
  );
}

/**
 * The note that goes out instead of the share-of-voice alerts an engine's change held (F7-09): only for a
 * project whose alerts were held, so not while it is learning.
 */
function engineNote(
  input: CheckToJudge,
  move: EngineMove,
  series: readonly SeriesVerdict[],
  found: Found,
): Finding<'engine_changed'>[] {
  // Its own series, or the one over all engines, which any engine's change holds.
  const held = series.some(
    ({ engine, outcome }) => outcome === 'held' && (engine === null || engine === move.engine),
  );
  if (!held) return [];
  return [
    {
      rule: 'engine_changed',
      key: engineKey(move.engine),
      facts: {
        ...found,
        engine: move.engine,
        model: move.model,
        moved: move.moved,
        projects: [input.project],
      },
    },
  ];
}
