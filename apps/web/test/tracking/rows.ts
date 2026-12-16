import { numberValue, stateValue, type MetricRow, type MetricState, type MetricValue } from '@cq/core';

/** Builders for the metric layer's stored rows, as the tracking screens read them. */

export const WEEK = '2026-11-30';
export const LAST_WEEK = '2026-11-23';
export const CORVANA = '0c0c0c0c-0000-4000-8000-000000000001';
export const PIPELOOP = '0c0c0c0c-0000-4000-8000-000000000002';
export const BRISKLY = '0c0c0c0c-0000-4000-8000-000000000003';
export const SALESMINT = '0c0c0c0c-0000-4000-8000-000000000004';

export const BASIS = { runs: 3, n_valid: 294, n_requested: 300 };

export const rate = (
  numerator: number,
  denominator: number,
  extra: Partial<MetricValue> = {},
): MetricValue => ({
  ...numberValue({ value: numerator / denominator, numerator, denominator }),
  ...extra,
});

export const state = (name: MetricState, extra: Partial<MetricValue> = {}): MetricValue => ({
  ...stateValue(name),
  ...extra,
});

export function row(
  metric: MetricRow['metric'],
  result: MetricValue,
  extra: Partial<MetricRow> = {},
): MetricRow {
  return {
    grain: 'week',
    week: WEEK,
    check_id: null,
    checked_on: null,
    prompt_id: null,
    engine: null,
    intent: null,
    language: null,
    branded: false,
    brand_id: CORVANA,
    model_label: null,
    metric,
    result,
    noise_band: null,
    detail: null,
    ...extra,
  };
}

/** Step 08 section 5's Corvana week and the week before, headline rows. */
export function corvanaTiles(): MetricRow[] {
  return [
    row(
      'mention_rate',
      rate(112, 294, { ...BASIS, range: [35 / 98, 39 / 98], verdict: 'within_normal_swing' }),
    ),
    row('mention_rate', rate(91, 295, { runs: 3, n_valid: 295, n_requested: 300 }), { week: LAST_WEEK }),
    row(
      'share_of_voice',
      rate(112, 789, { ...BASIS, range: [35 / 267, 39 / 260], verdict: 'within_normal_swing' }),
    ),
    row('share_of_voice', rate(91, 669), { week: LAST_WEEK }),
    row('average_position', {
      ...numberValue({ value: 347 / 112, numerator: 347, denominator: 112, range: [110 / 38, 119 / 35] }),
      ...BASIS,
      verdict: 'within_normal_swing',
    }),
    row('average_position', numberValue({ value: 3.4, numerator: 309, denominator: 91 }), {
      week: LAST_WEEK,
    }),
    row('citation_rate', rate(67, 262, { ...BASIS, range: [20 / 87, 24 / 87], verdict: 'real_change' })),
    row('citation_rate', rate(34, 264), { week: LAST_WEEK }),
  ];
}
