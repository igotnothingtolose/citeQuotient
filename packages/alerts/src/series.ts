import {
  ENGINES,
  addDays,
  dayStart,
  designEffectOf,
  engineDesignEffect,
  judgeDailySov,
  judgeSov,
  modelShift,
  storedLabelCounts,
  weekKey,
  type AlertCadence,
  type Engine,
  type MetricRow,
  type ModelShift,
  type NoiseParams,
  type SovCheck,
  type SovJudgement,
  type SovOutcome,
} from '@cq/core';

/**
 * A project's share of voice as the rule reads it (F7-02): five series, one per engine and one over all
 * of them, each a list of checks. A project's weekly prompts and its daily ones are series of their own:
 * they are asked at different times and judged differently (S14-05). The values are the stored rows of
 * single questions, whose mentions add up to the share the overview shows.
 */

/** One question's client share of voice in one check, on one engine or over all of them. */
export interface SovReading {
  readonly prompt_id: string;
  readonly on: string;
  readonly engine: Engine | null;
  /** The client's mentions, and every brand's. */
  readonly mentions: number;
  readonly of: number;
  readonly valid: number;
  readonly requested: number;
  readonly partial: boolean;
}

/** The readings of stored rows; `partial` holds the checks some of whose answers never came back. */
export function sovReadings(
  rows: readonly MetricRow[],
  client: string,
  partial: ReadonlySet<string>,
): SovReading[] {
  return rows.flatMap((row) =>
    row.grain === 'prompt' &&
    row.metric === 'share_of_voice' &&
    row.brand_id === client &&
    !row.branded &&
    row.prompt_id !== null &&
    row.check_id !== null &&
    row.checked_on !== null
      ? [
          {
            prompt_id: row.prompt_id,
            on: row.checked_on,
            engine: row.engine,
            mentions: row.result.numerator ?? 0,
            of: row.result.denominator ?? 0,
            valid: row.result.n_valid,
            requested: row.result.n_requested,
            partial: partial.has(row.check_id),
          },
        ]
      : [],
  );
}

/** Which check a reading belongs to: a week's, or a day's. */
const checkOf = (cadence: AlertCadence, on: string): string =>
  cadence === 'weekly' ? weekKey(dayStart(on)) : on;

/** One of the five series, oldest check first. */
export function sovSeries(
  readings: readonly SovReading[],
  cadence: AlertCadence,
  engine: Engine | null,
): SovCheck[] {
  const checks = new Map<string, SovReading[]>();
  for (const reading of readings) {
    if (reading.engine !== engine) continue;
    const key = checkOf(cadence, reading.on);
    checks.set(key, [...(checks.get(key) ?? []), reading]);
  }
  const sum = (own: readonly SovReading[], of: (reading: SovReading) => number): number =>
    own.reduce((total, reading) => total + of(reading), 0);
  return [...checks.keys()].sort().map((key) => {
    const own = checks.get(key) ?? [];
    return {
      on:
        own
          .map((reading) => reading.on)
          .sort()
          .at(-1) ?? key,
      tally: { x: sum(own, (reading) => reading.mentions), n: sum(own, (reading) => reading.of) },
      valid: sum(own, (reading) => reading.valid),
      requested: sum(own, (reading) => reading.requested),
      partial: own.some((reading) => reading.partial),
      prompts: [...new Set(own.map((reading) => reading.prompt_id))].sort(),
    };
  });
}

/** What an engine did this week that no brand did (SP-36, F7-09). */
export interface EngineMove {
  readonly engine: Engine;
  /** The model it answers with now, when that is another one than the week before. */
  readonly model: ModelShift | null;
  /** Which way every tracked brand moved on it at once, if they did. */
  readonly moved: 'up' | 'down' | null;
}

/** The engines whose model or whose every brand moved, and whether every brand moved over all of them. */
export function engineMoves(
  rows: readonly MetricRow[],
  week: string,
  noise: NoiseParams,
): { readonly engines: readonly EngineMove[]; readonly overall: boolean } {
  const weekly = rows.filter((row) => row.grain === 'week');
  const before = [...new Set(weekly.map((row) => row.week))]
    .filter((each) => each < week)
    .sort()
    .at(-1);
  const moved = weekly.filter((row) => row.week === week && row.metric === 'brands_moved');
  const engines = ENGINES.flatMap((engine): EngineMove[] => {
    const model =
      before === undefined
        ? null
        : modelShift(
            storedLabelCounts(weekly, week, engine),
            storedLabelCounts(weekly, before, engine),
            engineDesignEffect(noise, engine),
          );
    const own = moved.find((row) => row.engine === engine);
    if (!model && !own) return [];
    return [{ engine, model, moved: own ? (own.detail?.direction === 'up' ? 'up' : 'down') : null }];
  });
  return { engines, overall: moved.some((row) => row.engine === null) };
}

/** `held`: judged, but the engine changed under it, so nothing is said of it (F7-09). */
export type SeriesOutcome = SovOutcome | 'held';

export interface SeriesVerdict {
  readonly engine: Engine | null;
  readonly outcome: SeriesOutcome;
  readonly judgement: SovJudgement;
}

const SERIES: readonly (Engine | null)[] = [null, ...ENGINES];

/**
 * Judges the five series as they stand at one check. All engines together say nothing when one of them
 * says nothing: an engine that stopped answering, or that changed, moves the whole.
 */
export function judgeSeries(input: {
  readonly cadence: AlertCadence;
  /** The check's day; a weekly check's is the Monday of its week. */
  readonly check: string;
  readonly readings: readonly SovReading[];
  readonly noise: NoiseParams;
  readonly moves: ReturnType<typeof engineMoves>;
}): SeriesVerdict[] {
  const upTo = input.cadence === 'weekly' ? addDays(input.check, 6) : input.check;
  const readings = input.readings.filter((reading) => reading.on <= upTo);
  const asked = SERIES.flatMap((engine) => {
    const checks = sovSeries(readings, input.cadence, engine);
    const now = checks.at(-1);
    return now && checkOf(input.cadence, now.on) === input.check
      ? [{ engine, checks, valid: now.valid }]
      : [];
  });
  const valid = Object.fromEntries(asked.map((series) => [series.engine ?? 'all', series.valid]));
  const judged = asked.map(({ engine, checks }) => {
    const rule = {
      deff:
        engine === null ? designEffectOf(valid, input.noise.rho) : engineDesignEffect(input.noise, engine),
      sigma: input.noise.sigma(engine ?? 'all', 'share_of_voice'),
    };
    return {
      engine,
      judgement: input.cadence === 'daily' ? judgeDailySov(checks, rule) : judgeSov(checks, rule),
    };
  });
  const thin = judged.some(
    ({ engine, judgement }) => engine !== null && judgement.outcome === 'low_coverage',
  );
  return judged.map(({ engine, judgement }) => {
    const { outcome } = judgement;
    const settled = outcome === 'fires' || outcome === 'no_alert';
    if (engine === null && thin && outcome !== 'partial')
      return { engine, judgement, outcome: 'low_coverage' as const };
    const changed =
      engine === null
        ? input.moves.overall || input.moves.engines.length > 0
        : input.moves.engines.some((move) => move.engine === engine);
    return { engine, judgement, outcome: settled && changed ? ('held' as const) : outcome };
  });
}
