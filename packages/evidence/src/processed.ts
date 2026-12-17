import {
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  METRIC_STATE_LABELS,
  SENTIMENT_GATE,
  csvLines,
  type AnswerStatus,
  type Engine,
  type ExtractionStatus,
  type GateResult,
  type Language,
  type Market,
  type StoredBrand,
  type StoredCitation,
} from '@cq/core';
import { NO_MODEL_LABEL, ROLE_WORDS, SENTIMENT_WORDS, sourceLabel, sourceType } from './card';

/*
 * The processed CSV of the answers behind a number (section 4.7; SP-33): for each run, what its
 * extraction derived (the brands in order with their role and sentiment label, the sources with
 * their type, and the flags), worded as the evidence card words them. Never the answer's text, the
 * phrases quoted from it, the titles of the pages it cites, its searches or DataForSEO's JSON: a
 * client who asks for every raw answer gets this file and the evidence inside reports.
 */

/** A brand as the export reads it: its place, name, role and sentiment label, never its phrases. */
export type ProcessedBrand = Pick<StoredBrand, 'position' | 'name' | 'role' | 'sentiment'>;

/**
 * A source as the export reads it: its address and type. A business profile keeps its name, which is
 * how the card names that source; a website's page title is not read.
 */
export type ProcessedCitation = Pick<
  StoredCitation,
  'position' | 'kind' | 'url' | 'host' | 'class' | 'subtype'
> & {
  readonly title?: string | null;
};

export interface ProcessedExtraction {
  readonly status: ExtractionStatus;
  readonly brands: readonly ProcessedBrand[];
  readonly citations: readonly ProcessedCitation[];
  readonly no_sources: boolean;
  readonly cited_not_named: boolean;
  readonly named_not_cited: boolean;
}

/** One run behind a number, with the scope it belongs to. */
export interface ProcessedRun {
  /** The Monday of the check's week, `YYYY-MM-DD`. */
  readonly week: string;
  /** The day the check was scheduled for, `YYYY-MM-DD` (UTC). */
  readonly checkedOn: string;
  readonly prompt: string;
  /** The prompt named the client when it was checked (F2-03). */
  readonly branded: boolean;
  /** The prompt's intent, as the screens word it. */
  readonly intent: string;
  readonly language: Language;
  readonly country: Market;
  readonly engine: Engine;
  /** "2 of 3", or the day of a daily check. */
  readonly run: string;
  readonly modelLabel: string | null;
  readonly capturedAt: string | null;
  /** Null when no answer came back for the run. */
  readonly status: AnswerStatus | null;
  /** Null until the answer is extracted. */
  readonly extraction: ProcessedExtraction | null;
  /** The address of the run's evidence card. */
  readonly card: string;
}

export interface ProcessedOptions {
  /** The project's client, for the columns about it. */
  readonly client: string | null;
  /** Each engine against step 05's sentiment bar; `SENTIMENT_GATE` when not given. */
  readonly sentimentGate?: Readonly<Record<Engine, GateResult>>;
}

const ANSWER_WORDS: Readonly<Record<AnswerStatus, string>> = {
  ok: 'Answered',
  no_answer: METRIC_STATE_LABELS.no_answer,
  no_ai_overview: METRIC_STATE_LABELS.no_ai_overview,
  error: 'Engine error',
};

const EXTRACTION_WORDS: Readonly<Record<ExtractionStatus, string>> = {
  complete: 'Extracted',
  pending_llm: 'Brands from the alias match; sentiment not checked yet',
  llm_failed: 'Model failed: brands from the alias match only',
  llm_unavailable: 'No model available: brands from the alias match only',
};

const NOT_CHECKED = 'Not checked';

/** "2026-12-07 05:12": a UTC time as a spreadsheet reads it. */
function utcMinute(iso: string | null): string {
  if (!iso) return '';
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? '' : time.toISOString().slice(0, 16).replace('T', ' ');
}

const yesNo = (value: boolean): string => (value ? 'Yes' : 'No');

/** The columns about the run's answer: what it returned and what its extraction derived. */
export function processedFields(run: ProcessedRun, options: ProcessedOptions): string[] {
  if (run.status !== 'ok') {
    // No answer to extract: the Answer column says why, and the rest stays empty, not "no".
    return [
      run.status === null ? 'Not returned' : ANSWER_WORDS[run.status],
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ];
  }
  const extraction = run.extraction;
  if (!extraction) {
    return [
      ANSWER_WORDS.ok,
      'Not extracted yet',
      NOT_CHECKED,
      '',
      '',
      NOT_CHECKED,
      '',
      NOT_CHECKED,
      NOT_CHECKED,
      NOT_CHECKED,
      NOT_CHECKED,
    ];
  }
  const held = (options.sentimentGate ?? SENTIMENT_GATE)[run.engine] === 'failed';
  const sentimentWords = (brand: ProcessedBrand) =>
    held ? 'Held back' : brand.sentiment ? SENTIMENT_WORDS[brand.sentiment] : NOT_CHECKED;
  const brands = [...extraction.brands].sort((a, b) => a.position - b.position);
  const client = brands.find((brand) => brand.role === 'client');
  const sources = [...extraction.citations].sort((a, b) => a.position - b.position);
  return [
    ANSWER_WORDS.ok,
    EXTRACTION_WORDS[extraction.status],
    yesNo(client !== undefined),
    client ? String(client.position) : '',
    client ? sentimentWords(client) : '',
    brands.length === 0
      ? 'None named'
      : brands
          .map(
            (brand) =>
              `${brand.position}. ${brand.name} (${ROLE_WORDS[brand.role]} · ${sentimentWords(brand)})`,
          )
          .join('; '),
    String(sources.length),
    sources.length === 0
      ? 'No sources shown'
      : sources
          .map((source) => `${source.position}. ${sourceLabel(source)} (${sourceType(source)})`)
          .join('; '),
    yesNo(extraction.cited_not_named),
    yesNo(extraction.named_not_cited),
    yesNo(extraction.no_sources),
  ];
}

/** The header row: the run's scope, then what came back and what was derived from it. */
export function processedHeader(options: ProcessedOptions): string[] {
  const client = options.client ?? 'Client';
  return [
    'Week',
    'Checked on',
    'Prompt',
    'Branded prompt',
    'Intent',
    'Language',
    'Country',
    'Engine',
    'Run',
    'Model label',
    'Captured (UTC)',
    'Answer',
    'Extraction',
    `${client} named`,
    `${client} position`,
    `${client} sentiment`,
    'Brands in order',
    'Sources',
    'Sources in order',
    'Cited but not named',
    'Named but not cited',
    'No sources shown',
    'Evidence card',
  ];
}

/** The runs as CSV, one line each, in the order given. */
export function processedCsv(runs: readonly ProcessedRun[], options: ProcessedOptions): string {
  return csvLines([
    processedHeader(options),
    ...runs.map((run) => [
      run.week,
      run.checkedOn,
      run.prompt,
      yesNo(run.branded),
      run.intent,
      LANGUAGE_LABELS[run.language],
      MARKET_LABELS[run.country],
      ENGINE_LABELS[run.engine],
      run.run,
      run.status === 'ok' || run.modelLabel ? (run.modelLabel ?? NO_MODEL_LABEL) : '',
      utcMinute(run.capturedAt),
      ...processedFields(run, options),
      run.card,
    ]),
  ]);
}
