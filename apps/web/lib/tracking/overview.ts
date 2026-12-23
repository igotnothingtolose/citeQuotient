import {
  ENGINES,
  ENGINE_LABELS,
  METRIC_LABELS,
  RUNS_PER_CHECK,
  METRIC_STATE_LABELS,
  SENTIMENTS,
  SOURCE_TYPES,
  TILE_METRICS,
  VERDICT_LABELS,
  basisWords,
  changeWords,
  findMetric,
  formatCount,
  formatMetric,
  formatPercent,
  formatRange,
  slotWeekday,
  verdictPill,
  weeklySlotOf,
  type Engine,
  type MetricName,
  type MetricRow,
  type PhraseCount,
  type SourceType,
  type TileMetric,
  type VerdictPill,
} from '@cq/core';

/*
 * The project overview's numbers in words (step 08 sections 4.4 and 4.6): pure functions over the
 * metric layer's stored rows, so the screen and its tests agree, and nothing here computes a metric
 * (SP-34). Every value comes with its range, its basis and its change in words (DR-02), or with the
 * reason there is no value (SP-35).
 */

/** Which rows a view reads: the headline by default. */
export interface ViewScope {
  readonly engine: Engine | null;
  readonly intent: string | null;
  readonly language: string | null;
  /** A prompt version: its own rows (the latest check of the week) replace the roll-ups. */
  readonly prompt: string | null;
}

export const HEADLINE: ViewScope = { engine: null, intent: null, language: null, prompt: null };

/** The latest check's row of a prompt in a week (a daily prompt has several). */
export function promptRow(
  rows: readonly MetricRow[],
  query: { week: string; prompt: string; metric: MetricName; engine: Engine | null; brand: string | null },
): MetricRow | undefined {
  let found: MetricRow | undefined;
  for (const row of rows) {
    if (
      row.grain !== 'prompt' ||
      row.week !== query.week ||
      row.prompt_id !== query.prompt ||
      row.metric !== query.metric ||
      row.engine !== query.engine ||
      row.brand_id !== query.brand
    )
      continue;
    if (
      !found ||
      (row.checked_on ?? '') > (found.checked_on ?? '') ||
      (row.checked_on === found.checked_on && (row.check_id ?? '') > (found.check_id ?? ''))
    )
      found = row;
  }
  return found;
}

/** The row a scope shows for a metric in a week: the roll-up, or the prompt's latest check. */
export function scopeRow(
  rows: readonly MetricRow[],
  scope: ViewScope,
  week: string,
  metric: MetricName,
  brand: string | null,
  branded = false,
): MetricRow | undefined {
  if (scope.prompt)
    return promptRow(rows, { week, prompt: scope.prompt, metric, engine: scope.engine, brand });
  return findMetric(rows, {
    week,
    metric,
    brand_id: brand,
    engine: scope.engine,
    intent: scope.intent,
    language: scope.language,
    branded,
  });
}

export interface TileView {
  readonly metric: TileMetric;
  readonly label: string;
  /** "38.1%", or the reason there is no number ("Not enough runs"). */
  readonly value: string;
  readonly hasValue: boolean;
  /** "35.7% to 39.8%": the lowest and highest run. */
  readonly range: string | null;
  /** "294 valid answers of 300". */
  readonly basis: string | null;
  readonly lastWeek: string | null;
  /** "+7.3 points", "0.3 places higher" or "no change". */
  readonly change: string | null;
  /** The verdict in words, as the change is written: "within normal swing", "real change". */
  readonly verdict: string | null;
  readonly pill: VerdictPill | null;
}

export function tileView(
  metric: TileMetric,
  current: MetricRow | undefined,
  previous: MetricRow | undefined,
  clientName: string,
): TileView {
  const label = METRIC_LABELS[metric];
  if (!current)
    return {
      metric,
      label,
      value: METRIC_STATE_LABELS.not_checked,
      hasValue: false,
      range: null,
      basis: null,
      lastWeek: null,
      change: null,
      verdict: null,
      pill: null,
    };
  const result = current.result;
  const before = previous?.result.value ?? null;
  const hasValue = result.value !== null;
  const change = hasValue && before !== null ? changeWords(metric, result.value ?? 0, before) : null;
  return {
    metric,
    label,
    value: formatMetric(metric, result),
    hasValue,
    range: formatRange(metric, result.range),
    basis: hasValue ? basisWords(metric, result, clientName) : null,
    lastWeek: previous ? formatMetric(metric, previous.result) : null,
    change,
    verdict: change !== null && result.verdict ? VERDICT_LABELS[result.verdict] : null,
    pill: verdictPill(metric, result, previous?.result),
  };
}

/** The four tiles of a scope in a week, against the week before (F2-12). */
export function tileViews(
  rows: readonly MetricRow[],
  scope: ViewScope,
  week: string,
  lastWeek: string,
  client: { readonly id: string; readonly name: string },
): TileView[] {
  return TILE_METRICS.map((metric) =>
    tileView(
      metric,
      scopeRow(rows, scope, week, metric, client.id),
      scopeRow(rows, scope, lastWeek, metric, client.id),
      client.name,
    ),
  );
}

// The trend ---------------------------------------------------------------------------------------

export interface TrendPoint {
  readonly week: string;
  /** Null where the week has no number: the line breaks there. */
  readonly value: number | null;
  readonly low: number | null;
  readonly high: number | null;
  /** What the band is: the bootstrap interval over 20 or more prompts, else the runs' range. */
  readonly band: 'bootstrap' | 'runs' | null;
  /** The value, or the reason there is none, in words. */
  readonly text: string;
  readonly range: string | null;
}

/** The weekly points of one metric, oldest first (F2-12). */
export function trendPoints(
  rows: readonly MetricRow[],
  scope: ViewScope,
  weeks: readonly string[],
  metric: TileMetric,
  clientId: string,
): TrendPoint[] {
  return [...weeks].sort().map((week) => {
    const row = scopeRow(rows, scope, week, metric, clientId);
    const result = row?.result;
    const band = result?.bootstrap ? 'bootstrap' : result?.range ? 'runs' : null;
    const interval = result?.bootstrap ?? result?.range ?? null;
    return {
      week,
      value: result?.value ?? null,
      low: interval?.[0] ?? null,
      high: interval?.[1] ?? null,
      band,
      text: result ? formatMetric(metric, result) : METRIC_STATE_LABELS.not_checked,
      range: result ? formatRange(metric, result.range) : null,
    };
  });
}

export interface TrendMarker {
  readonly letter: string;
  readonly week: string;
  readonly text: string;
}

/** "PipeLoop, Briskly and Salesmint". */
export const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/**
 * The chart's markers (F2-12, F2-20, SP-36): a model label that changed, two labels in one week
 * (that engine's numbers split by label), prompts re-marked branded or not (the headline restarts
 * there), and every tracked brand moving the same way at once (most likely the engine, not the
 * brands). Lettered in time order. A chart of one engine shows that engine's markers and the
 * re-marked prompts; one of all engines shows them all.
 */
export function trendMarkers(
  annotations: readonly MetricRow[],
  weeks: readonly string[],
  promptText: (promptId: string) => string | undefined,
  chartEngine: Engine | null = null,
): TrendMarker[] {
  const inRange = new Set(weeks);
  const events: { week: string; text: string }[] = [];
  for (const row of annotations) {
    if (row.grain !== 'week' || !inRange.has(row.week)) continue;
    const shown =
      chartEngine === null ||
      row.engine === chartEngine ||
      (row.engine === null && row.metric !== 'brands_moved');
    if (!shown) continue;
    const detail = row.detail ?? {};
    const labels = Array.isArray(detail.labels) ? detail.labels.map(String) : [];
    const previous = Array.isArray(detail.previous) ? detail.previous.map(String) : [];
    const engine = row.engine ? ENGINE_LABELS[row.engine] : 'An engine';
    if (row.metric === 'model_label_changed')
      events.push({
        week: row.week,
        text: `${engine}’s model label changed from ${listed(previous)} to ${listed(labels)}.`,
      });
    if (row.metric === 'model_two_labels')
      events.push({
        week: row.week,
        text: `${engine} answered with two model labels (${listed(labels)}), so its numbers are split by label this week.`,
      });
    if (row.metric === 'branded_remarked') {
      const left = Array.isArray(detail.left) ? detail.left.map(String) : [];
      const joined = Array.isArray(detail.joined) ? detail.joined.map(String) : [];
      const quote = (ids: string[]) => listed(ids.map((id) => `“${promptText(id) ?? 'a prompt'}”`));
      const parts = [
        left.length > 0
          ? `${quote(left)} now ${left.length === 1 ? 'names' : 'name'} the client and left the headline`
          : '',
        joined.length > 0
          ? `${quote(joined)} no longer ${joined.length === 1 ? 'names' : 'name'} the client and joined it`
          : '',
      ].filter(Boolean);
      events.push({ week: row.week, text: `${parts.join('; ')}. The headline numbers restart here.` });
    }
    if (row.metric === 'brands_moved') {
      const where = row.engine ? `on ${ENGINE_LABELS[row.engine]}` : 'across all engines';
      const count = Array.isArray(detail.brands) ? detail.brands.length : 0;
      events.push({
        week: row.week,
        text: `Every tracked brand’s mention rate ${detail.direction === 'up' ? 'rose' : 'fell'} at once ${where} (${count} brands): most likely the engine changed, not the brands.`,
      });
    }
  }
  events.sort((a, b) => a.week.localeCompare(b.week) || a.text.localeCompare(b.text));
  return events.map((event, index) => ({ ...event, letter: String.fromCharCode(65 + (index % 26)) }));
}

// Splits ------------------------------------------------------------------------------------------

export interface EngineSplit {
  readonly engine: Engine;
  readonly label: string;
  readonly shareOfVoice: string;
  readonly shareValue: number | null;
  readonly mentionRate: string;
  readonly valid: number;
  /** "gemini-3-pro" or "No model label disclosed"; two when the week split it. */
  readonly models: string;
  readonly coverage: string | null;
  /** A week with two labels shows each label's own numbers (SP-36). */
  readonly byLabel: readonly {
    readonly label: string;
    readonly mentionRate: string;
    readonly valid: number;
  }[];
}

/** The client by engine (F2-12): share of voice and mention rate, each engine's model label and coverage. */
export function engineSplits(
  rows: readonly MetricRow[],
  scope: ViewScope,
  week: string,
  clientId: string,
): EngineSplit[] {
  return ENGINES.map((engine) => {
    const at = { ...scope, engine };
    const voice = scopeRow(rows, at, week, 'share_of_voice', clientId);
    const mention = scopeRow(rows, at, week, 'mention_rate', clientId);
    const coverage = findMetric(rows, { week, metric: 'coverage', engine });
    const labels = [
      ...new Set(
        (mention ?? coverage)?.result.model_labels
          .filter((entry) => entry.engine === engine)
          .map((entry) => entry.label)
          .filter((label): label is string => label !== null),
      ),
    ];
    const byLabel = rows
      .filter(
        (row) =>
          row.grain === 'week' &&
          row.week === week &&
          row.engine === engine &&
          row.model_label !== null &&
          row.metric === 'mention_rate' &&
          row.brand_id === clientId &&
          !row.branded,
      )
      .map((row) => ({
        label: row.model_label ?? '',
        mentionRate: formatMetric('mention_rate', row.result),
        valid: row.result.n_valid,
      }));
    return {
      engine,
      label: ENGINE_LABELS[engine],
      shareOfVoice: voice ? formatMetric('share_of_voice', voice.result) : METRIC_STATE_LABELS.not_checked,
      shareValue: voice?.result.value ?? null,
      mentionRate: mention ? formatMetric('mention_rate', mention.result) : METRIC_STATE_LABELS.not_checked,
      valid: mention?.result.n_valid ?? 0,
      models: labels.length > 0 ? listed(labels) : 'No model label disclosed',
      coverage:
        coverage?.result.value !== null && coverage?.result.value !== undefined
          ? formatPercent(coverage.result.value, 0)
          : null,
      byLabel,
    };
  });
}

export interface IntentSplit {
  readonly intent: string;
  readonly mentionRate: TileView;
  readonly shareOfVoice: string;
  readonly citationRate: string;
}

/** The client by intent (F2-12), on the engine chosen. */
export function intentSplits(
  rows: readonly MetricRow[],
  engine: Engine | null,
  week: string,
  lastWeek: string,
  intents: readonly string[],
  client: { readonly id: string; readonly name: string },
): IntentSplit[] {
  return intents.flatMap((intent) => {
    const scope = { engine, intent, language: null, prompt: null };
    const mention = scopeRow(rows, scope, week, 'mention_rate', client.id);
    if (!mention) return [];
    const voice = scopeRow(rows, scope, week, 'share_of_voice', client.id);
    const citation = scopeRow(rows, scope, week, 'citation_rate', client.id);
    return [
      {
        intent,
        mentionRate: tileView(
          'mention_rate',
          mention,
          scopeRow(rows, scope, lastWeek, 'mention_rate', client.id),
          client.name,
        ),
        shareOfVoice: voice ? formatMetric('share_of_voice', voice.result) : METRIC_STATE_LABELS.not_checked,
        citationRate: citation
          ? formatMetric('citation_rate', citation.result)
          : METRIC_STATE_LABELS.not_checked,
      },
    ];
  });
}

// How AI describes each brand ---------------------------------------------------------------------

export interface BrandLine {
  readonly brandId: string;
  readonly name: string;
  readonly client: boolean;
  readonly shareOfVoice: string;
  readonly shareValue: number | null;
  /** Each sentiment's share with no decimals ("64%"), or null below 20 mentions. */
  readonly sentiment: Readonly<Record<(typeof SENTIMENTS)[number], string>> | null;
  readonly sentimentValues: Readonly<Record<(typeof SENTIMENTS)[number], number>> | null;
  /** Why there are no shares: "Not enough mentions", or labels held for a failed engine. */
  readonly sentimentNote: string | null;
  readonly phrases: readonly PhraseCount[];
  readonly mentions: number;
}

const phrasesOf = (row: MetricRow | undefined): PhraseCount[] => {
  const list = row?.detail?.phrases;
  return Array.isArray(list)
    ? list.flatMap((entry: unknown) => {
        const item = entry as { text?: unknown; count?: unknown };
        return typeof item.text === 'string' && typeof item.count === 'number'
          ? [{ text: item.text, count: item.count }]
          : [];
      })
    : [];
};

/**
 * One line per tracked brand (F2-13): share of voice, the shares of its mentions that are positive,
 * neutral and negative, and the phrases used most. Non-branded prompts, on the engine chosen; most
 * mentioned first; brands no answer names are left out.
 */
export function brandLines(
  rows: readonly MetricRow[],
  engine: Engine | null,
  week: string,
  brands: readonly { readonly id: string; readonly name: string; readonly role: 'client' | 'rival' }[],
): BrandLine[] {
  const lines = brands.flatMap((brand): BrandLine[] => {
    const at = (metric: MetricName) => findMetric(rows, { week, metric, brand_id: brand.id, engine });
    const voice = at('share_of_voice');
    if (!voice || voice.result.numerator === null || voice.result.numerator === 0) return [];
    const shares = SENTIMENTS.map((sentiment) => at(`sentiment_${sentiment}`));
    const values = shares.map((row) => row?.result.value ?? null);
    const complete = values.every((value) => value !== null);
    const held = shares.find((row) => Array.isArray(row?.detail?.labels_held))?.detail?.labels_held;
    const heldNames = Array.isArray(held)
      ? held.map((each) => ENGINE_LABELS[each as Engine] ?? String(each))
      : [];
    const state = shares[0]?.result.state ?? null;
    return [
      {
        brandId: brand.id,
        name: brand.name,
        client: brand.role === 'client',
        shareOfVoice: formatMetric('share_of_voice', voice.result),
        shareValue: voice.result.value,
        sentiment: complete
          ? {
              positive: formatPercent(values[0] ?? 0, 0),
              neutral: formatPercent(values[1] ?? 0, 0),
              negative: formatPercent(values[2] ?? 0, 0),
            }
          : null,
        sentimentValues: complete
          ? { positive: values[0] ?? 0, neutral: values[1] ?? 0, negative: values[2] ?? 0 }
          : null,
        sentimentNote: complete
          ? heldNames.length > 0
            ? `${listed(heldNames)} left out: ${heldNames.length === 1 ? 'it' : 'they'} failed the sentiment check`
            : null
          : state === 'not_checked' && heldNames.length > 0
            ? `Labels held: ${listed(heldNames)} failed the sentiment check`
            : state
              ? METRIC_STATE_LABELS[state]
              : METRIC_STATE_LABELS.not_checked,
        phrases: phrasesOf(at('phrases')),
        mentions: voice.result.numerator,
      },
    ];
  });
  return lines.sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name));
}

// The branded panel and the supporting measures ---------------------------------------------------

export interface BrandedPanel {
  readonly prompts: number;
  readonly valid: number;
  /** "97.1%". */
  readonly namedIn: string;
  readonly named: number;
  /** "71%" of the client's mentions, or the reason there is none. */
  readonly positive: string;
  readonly positiveCount: number | null;
  readonly mentions: number | null;
  readonly phrases: readonly PhraseCount[];
}

/** The branded prompts' own panel (F2-14); null when the week has no branded answers. */
export function brandedPanel(
  rows: readonly MetricRow[],
  engine: Engine | null,
  week: string,
  clientId: string,
): BrandedPanel | null {
  const at = (metric: MetricName, brand: string | null) =>
    findMetric(rows, { week, metric, brand_id: brand, engine, branded: true });
  const mention = at('mention_rate', clientId);
  if (!mention) return null;
  const positive = at('sentiment_positive', clientId);
  return {
    prompts: at('prompt_count', null)?.result.value ?? 0,
    valid: mention.result.n_valid,
    namedIn: formatMetric('mention_rate', mention.result),
    named: mention.result.numerator ?? 0,
    positive: positive
      ? formatMetric('sentiment_positive', positive.result, 0)
      : METRIC_STATE_LABELS.not_checked,
    positiveCount: positive?.result.numerator ?? null,
    mentions: positive?.result.denominator ?? null,
    phrases: phrasesOf(at('phrases', clientId)),
  };
}

export const SOURCE_LABELS: Readonly<Record<SourceType, string>> = {
  own: 'Own site',
  business_profile: 'Business profiles',
  rival: 'Rival sites',
  third_party: 'Third party',
  community: 'Community',
};

export interface SupportingMeasures {
  readonly citationShare: string;
  readonly citationShareBasis: string | null;
  readonly citedNotNamed: string;
  readonly citedNotNamedBasis: string | null;
  readonly sources: readonly {
    readonly type: SourceType;
    readonly label: string;
    readonly share: number;
    readonly text: string;
  }[];
  readonly sourceTotal: number;
}

/** Citation share, cited but not named and where cited sources come from (F2-10, F3-11). */
export function supportingMeasures(
  rows: readonly MetricRow[],
  engine: Engine | null,
  intent: string | null,
  language: string | null,
  week: string,
  client: { readonly id: string; readonly name: string },
): SupportingMeasures {
  const at = (metric: MetricName, brand: string | null) =>
    findMetric(rows, { week, metric, brand_id: brand, engine, intent, language });
  const share = at('citation_share', client.id);
  const cited = at('cited_not_named', client.id);
  const sources = SOURCE_TYPES.flatMap((type) => {
    const row = at(`source_${type}`, null);
    return row?.result.value !== null && row?.result.value !== undefined
      ? [
          {
            type,
            label: SOURCE_LABELS[type],
            share: row.result.value,
            text: formatPercent(row.result.value, 0),
          },
        ]
      : [];
  });
  const sourceTotal = at('source_own', null)?.result.denominator ?? 0;
  return {
    citationShare: share ? formatMetric('citation_share', share.result) : METRIC_STATE_LABELS.not_checked,
    citationShareBasis:
      share?.result.value !== null && share?.result.value !== undefined
        ? `${formatCount(share.result.numerator ?? 0)} of ${formatCount(share.result.denominator ?? 0)} citations go to ${client.name}’s pages`
        : null,
    citedNotNamed: cited ? formatMetric('cited_not_named', cited.result) : METRIC_STATE_LABELS.not_checked,
    citedNotNamedBasis:
      cited?.result.value !== null && cited?.result.value !== undefined
        ? `${formatCount(cited.result.numerator ?? 0)} of ${formatCount(cited.result.denominator ?? 0)} answers cite ${client.name}’s site without naming it`
        : null,
    sources,
    sourceTotal,
  };
}

/** A prompt count in words: "25 non-branded prompts". */
export const promptsWords = (count: number, kind: 'non-branded' | 'branded'): string =>
  `${formatCount(count)} ${kind} ${count === 1 ? 'prompt' : 'prompts'}`;

const WEEKDAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

/** The project's weekly day (its slot, F2-06): "weekly on Tuesdays · 4 engines × 3 runs". */
export function scheduleWords(projectId: string): string {
  return `weekly on ${WEEKDAYS[slotWeekday(weeklySlotOf(projectId))] ?? 'its day'} · ${ENGINES.length} engines × ${RUNS_PER_CHECK} runs`;
}
