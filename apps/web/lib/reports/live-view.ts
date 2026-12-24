import { listWords } from '@cq/audit';
import {
  addDays,
  HEADLINE,
  MARKET_LABELS,
  mergedBasis,
  metricRowOf,
  storedCellOf,
  tileViews,
  trendMarkers,
  trendPoints,
  type MetricRow,
  type TileView,
  type TrendMarker,
  type TrendPoint,
  type ViewSection,
} from '@cq/core';
import { bandWords, datedDay, modelWords, periodWords, shortDay, TREND_WEEKS } from '@cq/reports';
import { isClientLinkToken } from '../evidence/shared';
import type { SharedView } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { matrixRows, type MatrixRow } from '../tracking/competitors';
import { addWeeks } from '../tracking/filters';
import { brandLines, type BrandLine } from '../tracking/overview';
import { promptCells, type PromptCell } from '../tracking/prompts';

/*
 * The live client view (step 13 section 4.7; F6-12): a project's current numbers for somebody who holds
 * its link. The database gives the sections the agency chose and nothing else; the numbers are the metric
 * layer's stored rows, put in words by what the overview, the competitors page and the reports use (SP-34).
 */

/** Holds the pass a right passcode gives, for this one view: its path is the view's own. */
export const VIEW_PASS = 'view_pass';

/** The view behind a link; null when there is none, without asking about a malformed address. */
export async function readSharedView(
  supabase: AppSupabase,
  token: string,
  pass: string | null,
): Promise<SharedView | null> {
  if (!isClientLinkToken(token)) return null;
  const { data, error } = await supabase.rpc('shared_view', { p_token: token, p_pass: pass });
  if (error) throw new Error(`Could not read the live view: ${error.message}`);
  return data;
}

export interface ViewQuestion {
  readonly id: string;
  readonly text: string;
  readonly language: string;
  /** Null for a question this week's checks did not ask, such as one just added. */
  readonly cells: readonly PromptCell[] | null;
}

export interface LiveView {
  /** "30 Nov to 6 Dec 2026 · last check 3 Dec 2026 · India". */
  readonly sub: string;
  /** No check has been counted yet: there is no number to show. */
  readonly waiting: boolean;
  /** Which models answered this week (SP-36). */
  readonly models: string;
  // Each section, or null when the agency shows it to nobody.
  readonly tiles: readonly TileView[] | null;
  readonly trend: {
    readonly points: readonly TrendPoint[];
    readonly band: string;
    readonly markers: readonly (TrendMarker & { readonly day: string })[];
    /** Where the line breaks, and why (SP-35). */
    readonly gaps: string | null;
  } | null;
  readonly questions: readonly ViewQuestion[] | null;
  readonly perception: readonly BrandLine[] | null;
  readonly matrix: readonly MatrixRow[] | null;
  readonly fixes: (SharedView & { state: 'open' })['fixes'] | null;
}

/** "The line breaks where a week has no number: 16 Nov (not checked) and 23 Nov (not enough runs)." */
function gapWords(points: readonly TrendPoint[]): string | null {
  const gaps = points.filter((point) => point.value === null);
  if (gaps.length === 0) return null;
  const weeks = gaps.map((point) => `${shortDay(point.week)} (${point.text.toLowerCase()})`);
  return `The line breaks where a week has no number: ${listWords(weeks)}.`;
}

function trendOf(rows: readonly MetricRow[], week: string, client: { id: string; name: string }) {
  const weeks = Array.from({ length: TREND_WEEKS }, (_, index) => addWeeks(week, index - TREND_WEEKS + 1));
  const all = trendPoints(rows, HEADLINE, weeks, 'share_of_voice', client.id);
  // A new client's line starts with its first number, as a report's does.
  const first = all.findIndex((point) => point.value !== null);
  const points = first === -1 ? [] : all.slice(first);
  const drawn = points.map((point) => point.week);
  return {
    points,
    band: bandWords(points),
    // Without their texts: a question that names the client is no part of this view.
    markers: trendMarkers(rows, drawn, () => undefined, null, client.name).map((marker) => ({
      ...marker,
      day: shortDay(marker.week),
    })),
    gaps: gapWords(points),
  };
}

export function liveView(shared: SharedView & { state: 'open' }): LiveView {
  const { client, week, sections } = shared;
  const market = MARKET_LABELS[shared.market];
  const fixes = sections.includes('fixes') ? shared.fixes : null;
  if (!client || !week)
    return {
      sub: market,
      waiting: true,
      models: '',
      tiles: null,
      trend: null,
      questions: null,
      perception: null,
      matrix: null,
      fixes,
    };

  const rows = shared.rows.map(metricRowOf);
  const shown = <T>(section: ViewSection, view: () => T): T | null =>
    sections.includes(section) ? view() : null;
  return {
    sub: [
      periodWords({ kind: 'weekly', from: week, to: addDays(week, 7) }, false).label,
      ...(shared.checked_on ? [`last check ${datedDay(shared.checked_on)}`] : []),
      market,
    ].join(' · '),
    waiting: false,
    models: modelWords(
      mergedBasis(rows.filter((row) => row.week === week).map((row) => row.result)).model_labels,
    ),
    tiles: shown('tiles', () => tileViews(rows, HEADLINE, week, addWeeks(week, -1), client)),
    trend: shown('trend', () => trendOf(rows, week, client)),
    questions: shown('prompts', () =>
      shared.questions.map(({ id, text, language }) => {
        const cells = promptCells(rows, { id, status: 'active' }, client);
        return { id, text, language, cells: cells.some((cell) => cell.checkId !== null) ? cells : null };
      }),
    ),
    perception: shown('perception', () => brandLines(rows, null, week, shared.brands)),
    matrix: shown('matrix', () =>
      matrixRows({
        cells: rows.flatMap((row) => storedCellOf(row) ?? []),
        prompts: shared.questions.map((question) => {
          const current = { ...question, status: 'active', is_branded: false, superseded_at: null } as const;
          return { current, versions: [current] };
        }),
        client,
        filters: { week, engine: null, intent: null, label: null, versus: null },
        // Only what this week's checks asked: a question added since has no winner yet.
        latest: false,
      }),
    ),
    fixes,
  };
}
