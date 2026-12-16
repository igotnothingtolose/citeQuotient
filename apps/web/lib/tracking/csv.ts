import {
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  METRIC_STATE_LABELS,
  VERDICT_LABELS,
  formatMetric,
  type Language,
  type MetricName,
  type MetricRow,
} from '@cq/core';

/*
 * CSV exports of metrics, never of answers (F2-12, SP-33): every column is a number the metric layer
 * stored, its basis, or a label of the scope it belongs to. Phrases quoted from answers and the
 * F4 cells live in the rows' `detail`, which no export reads, and no answer text or DataForSEO JSON
 * is ever loaded for one.
 */

/** The metrics an export carries: F2's numbers, their supporting measures and the source mix. */
export const EXPORTED_METRICS: readonly MetricName[] = [
  'mention_rate',
  'share_of_voice',
  'share_of_voice_weighted',
  'average_position',
  'citation_rate',
  'citation_share',
  'cited_not_named',
  'sentiment_positive',
  'sentiment_neutral',
  'sentiment_negative',
  'coverage',
  'prompt_count',
  'source_own',
  'source_business_profile',
  'source_rival',
  'source_third_party',
  'source_community',
];

const METRIC_NAMES: Readonly<Partial<Record<MetricName, string>>> = {
  mention_rate: 'Mention rate',
  share_of_voice: 'Share of voice',
  share_of_voice_weighted: 'Share of voice (position-weighted)',
  average_position: 'Average position',
  citation_rate: 'Citation rate',
  citation_share: 'Citation share',
  cited_not_named: 'Cited but not named',
  sentiment_positive: 'Positive mentions',
  sentiment_neutral: 'Neutral mentions',
  sentiment_negative: 'Negative mentions',
  coverage: 'Coverage',
  prompt_count: 'Prompts',
  source_own: 'Sources: own site',
  source_business_profile: 'Sources: business profiles',
  source_rival: 'Sources: rival sites',
  source_third_party: 'Sources: third party',
  source_community: 'Sources: community',
};

/**
 * One field: quoted when it holds a comma, a quote or a line break; text that a spreadsheet would
 * read as a formula starts with an apostrophe.
 */
export function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(6))) : '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvLines(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return `${rows.map((row) => row.map(csvField).join(',')).join('\r\n')}\r\n`;
}

/** A week's stored rows as CSV: one line per scope, brand and metric. */
export function metricsCsv(
  rows: readonly MetricRow[],
  brandName: (brandId: string) => string | undefined,
): string {
  const kept = rows.filter((row) => row.grain === 'week' && EXPORTED_METRICS.includes(row.metric));
  const order = (row: MetricRow) =>
    [
      row.branded ? '1' : '0',
      row.engine ?? '',
      row.intent ?? '',
      row.language ?? '',
      row.model_label ?? '',
      row.brand_id === null ? '' : (brandName(row.brand_id) ?? row.brand_id),
      String(EXPORTED_METRICS.indexOf(row.metric)).padStart(2, '0'),
    ].join('|');
  const sorted = [...kept].sort((a, b) => order(a).localeCompare(order(b)));
  return csvLines([
    [
      'Week',
      'Prompts',
      'Engine',
      'Intent',
      'Language',
      'Model label',
      'Brand',
      'Metric',
      'Shown',
      'Value',
      'Reason for no value',
      'Numerator',
      'Denominator',
      'Lowest run',
      'Highest run',
      'Runs',
      'Valid answers',
      'Requested answers',
      'Coverage',
      'Change verdict',
    ],
    ...sorted.map((row) => {
      const result = row.result;
      return [
        row.week,
        row.branded ? 'Branded' : 'Non-branded',
        row.engine ? ENGINE_LABELS[row.engine] : 'All engines',
        row.intent ?? 'All intents',
        row.language ? (LANGUAGE_LABELS[row.language as Language] ?? row.language) : 'All languages',
        row.model_label ?? '',
        row.brand_id === null ? '' : (brandName(row.brand_id) ?? ''),
        METRIC_NAMES[row.metric] ?? row.metric,
        row.metric === 'prompt_count' ? String(result.value ?? '') : formatMetric(row.metric, result),
        result.value,
        result.state ? METRIC_STATE_LABELS[result.state] : '',
        result.numerator,
        result.denominator,
        result.range?.[0],
        result.range?.[1],
        result.runs,
        result.n_valid,
        result.n_requested,
        result.coverage,
        result.verdict ? VERDICT_LABELS[result.verdict] : '',
      ];
    }),
  ]);
}

/** A file name for a download: letters, digits and dashes only. */
export function csvFileName(...parts: readonly string[]): string {
  const name = parts
    .join('-')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${name || 'export'}.csv`;
}
