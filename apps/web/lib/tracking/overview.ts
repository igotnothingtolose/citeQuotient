import {
  ENGINES,
  ENGINE_LABELS,
  RUNS_PER_CHECK,
  METRIC_STATE_LABELS,
  SENTIMENTS,
  SOURCE_TYPES,
  findMetric,
  formatCount,
  formatMetric,
  formatPercent,
  listed,
  scopeRow,
  slotWeekday,
  tileView,
  weeklySlotOf,
  type Engine,
  type MetricName,
  type MetricRow,
  type PhraseCount,
  type SourceType,
  type TileView,
  type ViewScope,
} from '@cq/core';

/*
 * The project overview's numbers in words (step 08 sections 4.4 and 4.6): pure functions over the
 * metric layer's stored rows, so the screen and its tests agree, and nothing here computes a metric
 * (SP-34). Every value comes with its range, its basis and its change in words (DR-02), or with the
 * reason there is no value (SP-35). The tiles and the trend are the metric layer's own (`view.ts`),
 * because reports and the client's live view show them too.
 */

export {
  HEADLINE,
  listed,
  promptRow,
  scopeRow,
  tileView,
  tileViews,
  trendMarkers,
  trendPoints,
  type TileView,
  type TrendMarker,
  type TrendPoint,
  type ViewScope,
} from '@cq/core';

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
