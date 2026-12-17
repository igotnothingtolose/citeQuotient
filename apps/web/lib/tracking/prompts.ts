import {
  CLIENT_LABELS,
  ENGINES,
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  METRIC_STATE_LABELS,
  MIN_PROMPTS_FOR_PRECISION,
  mdcWords,
  type ClientLabel,
  type Engine,
  type MetricRow,
} from '@cq/core';
import type { PromptRow, PromptStatus } from '../supabase/database';
import { csvLines } from './csv';
import { INTENT_LABELS } from './filters';

/*
 * The prompt table (step 08 sections 4.3 and 4.5): one row per prompt, one cell per engine with how
 * many of the latest check's runs named the client ("2 of 3"), or why there is no count ("No AI
 * Overview", "Not enough runs"). Cells read the metric layer's prompt rows (SP-34) and are coloured
 * by its client label; every cell links to the answers behind it (F2-17).
 */

export interface PromptCell {
  readonly engine: Engine;
  /** "2 of 3", or why there is no count. */
  readonly text: string;
  readonly named: number | null;
  readonly runs: number | null;
  /** The metric layer's label for the client in this cell (strong, weak, missing, open). */
  readonly label: ClientLabel | null;
  readonly checkId: string | null;
  readonly checkedOn: string | null;
  /** "Corvana named in 2 of 3 runs. Winner: PipeLoop." */
  readonly title: string | null;
}

/** Words for the cells of a prompt with no check yet: queued for its first, or paused. */
export const QUEUED = 'Queued';
export const PAUSED = 'Paused';

/** The check a prompt version's cells show: its latest among the rows read. */
export function latestCheckOf(
  rows: readonly MetricRow[],
  promptId: string,
): { readonly checkId: string; readonly checkedOn: string } | null {
  let found: { checkId: string; checkedOn: string } | null = null;
  for (const row of rows) {
    if (row.grain !== 'prompt' || row.prompt_id !== promptId || !row.check_id || !row.checked_on) continue;
    if (
      !found ||
      row.checked_on > found.checkedOn ||
      (row.checked_on === found.checkedOn && row.check_id > found.checkId)
    )
      found = { checkId: row.check_id, checkedOn: row.checked_on };
  }
  return found;
}

const winnerNames = (detail: Readonly<Record<string, unknown>> | null): string[] => {
  const winners = Array.isArray(detail?.winners) ? detail.winners.map(String) : [];
  const brands = Array.isArray(detail?.brands) ? (detail.brands as { key?: unknown; name?: unknown }[]) : [];
  return winners.map((key) => {
    const brand = brands.find((entry) => entry.key === key);
    return typeof brand?.name === 'string' ? brand.name : key;
  });
};

const listed = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/** A prompt version's four cells from its latest check (F2-12, section 4.5). */
export function promptCells(
  rows: readonly MetricRow[],
  prompt: { readonly id: string; readonly status: PromptStatus },
  client: { readonly id: string; readonly name: string },
): PromptCell[] {
  const latest = latestCheckOf(rows, prompt.id);
  const ofCheck = latest
    ? rows.filter(
        (row) => row.grain === 'prompt' && row.check_id === latest.checkId && row.prompt_id === prompt.id,
      )
    : [];
  return ENGINES.map((engine): PromptCell => {
    const empty = {
      engine,
      named: null,
      runs: null,
      label: null,
      checkId: latest?.checkId ?? null,
      checkedOn: latest?.checkedOn ?? null,
      title: null,
    };
    const mention = ofCheck.find(
      (row) => row.metric === 'mention_rate' && row.engine === engine && row.brand_id === client.id,
    );
    if (!latest) return { ...empty, text: prompt.status === 'paused' ? PAUSED : QUEUED };
    if (!mention) return { ...empty, text: METRIC_STATE_LABELS.not_checked };
    const result = mention.result;
    if (result.value === null)
      return {
        ...empty,
        text: result.state ? METRIC_STATE_LABELS[result.state] : METRIC_STATE_LABELS.not_checked,
      };
    const named = result.numerator ?? 0;
    const runs = result.denominator ?? 0;
    const cell = ofCheck.find(
      (row) => row.metric === 'cell' && row.engine === engine && row.brand_id === null,
    );
    const label = cell?.detail?.client_label;
    const winners = winnerNames(cell?.detail ?? null);
    return {
      ...empty,
      text: `${named} of ${runs}`,
      named,
      runs,
      label: (CLIENT_LABELS as readonly unknown[]).includes(label) ? (label as ClientLabel) : null,
      title: `${client.name} named in ${named} of ${runs} ${runs === 1 ? 'run' : 'runs'}. ${
        winners.length > 0 ? `Winner: ${listed(winners)}.` : 'Nobody wins.'
      }`,
    };
  });
}

/**
 * Every active prompt names the client (F2-20): the headline numbers have nothing to read, so the
 * screens suggest discovery prompts. The branded prompts keep their own panel (F2-04).
 */
export const ALL_BRANDED_WORDS =
  'Every prompt names the client, so the headline numbers have nothing to measure. Add discovery prompts: questions a buyer asks without naming any brand. The branded prompts keep their own panel.';

/** The sensitivity banner (F2-05): the smallest change the prompts can detect, and a warning below 25. */
export function sensitivityNotice(
  nonBranded: number,
  daily: { readonly limit: number | null; readonly used: number },
  branded = 0,
): { readonly warn: boolean; readonly title: string; readonly body: string } {
  const mdc = mdcWords(nonBranded);
  const warn = nonBranded < MIN_PROMPTS_FOR_PRECISION;
  const title = mdc
    ? `Smallest change these prompts can detect: about ${mdc}.`
    : 'No non-branded prompts yet, so no change can be judged.';
  if (nonBranded === 0 && branded > 0) return { warn, title, body: ALL_BRANDED_WORDS };
  if (warn)
    return {
      warn,
      title,
      body: `Fewer than ${MIN_PROMPTS_FOR_PRECISION} non-branded prompts: a client’s numbers rest only on its own prompts, so moves under this read as normal swing. Add ${MIN_PROMPTS_FOR_PRECISION - nonBranded} to reach ${mdcWords(MIN_PROMPTS_FOR_PRECISION) ?? ''}.`,
    };
  const dailyWords =
    daily.limit === 0
      ? 'Daily runs for priority prompts come with Agency Growth.'
      : daily.limit === null
        ? `Daily runs: ${daily.used} priority ${daily.used === 1 ? 'prompt' : 'prompts'}.`
        : `Daily runs: ${daily.used} of ${daily.limit} priority prompts.`;
  return { warn, title, body: `Branded prompts are reported apart and don’t count here. ${dailyWords}` };
}

/** One prompt as the table and its CSV show it. */
export interface PromptLine {
  readonly prompt: Pick<
    PromptRow,
    'id' | 'text' | 'intent' | 'language' | 'country' | 'schedule' | 'status' | 'is_branded' | 'version'
  >;
  readonly cells: readonly PromptCell[];
}

const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * The prompt table as CSV: the agency's own prompts and their counts, never an answer (SP-33).
 */
export function promptsCsv(lines: readonly PromptLine[]): string {
  return csvLines([
    [
      'Prompt',
      'Version',
      'Intent',
      'Language',
      'Country',
      'Schedule',
      'Status',
      'Branded',
      'Latest check',
      ...ENGINES.map((engine) => ENGINE_LABELS[engine]),
    ],
    ...lines.map(({ prompt, cells }) => [
      prompt.text,
      prompt.version,
      INTENT_LABELS[prompt.intent],
      LANGUAGE_LABELS[prompt.language],
      MARKET_LABELS[prompt.country],
      capitalise(prompt.schedule),
      capitalise(prompt.status),
      prompt.is_branded ? 'Yes' : 'No',
      cells.find((cell) => cell.checkedOn)?.checkedOn ?? '',
      ...cells.map((cell) => cell.text),
    ]),
  ]);
}
