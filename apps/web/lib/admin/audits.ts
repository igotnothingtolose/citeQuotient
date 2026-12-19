import { elapsedWords, type AuditFailure } from '@cq/audit';
import {
  ENGINES,
  ENGINE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  auditCostGap,
  auditEstimateMicros,
  auditInTime,
  auditRecord,
  formatDollars,
  formatPercent,
  type AuditState,
} from '@cq/core';
import { PRIORITY_PRICE_MICROS } from '../audits/cost';
import type { AdminAuditRow, AuditTiming } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';

/*
 * The founders' log of every audit on /admin (step 10 sections 4.1, 4.8 and 8; F1-18; Gate 1): how long
 * each took, stage by stage, what each engine returned and when, which answers were asked for again in
 * Live mode, and what it really cost beside its plan. A customer sees none of the costs.
 */

/** How many audits the database lists, newest first. */
export const AUDITS_LISTED = 100;

export interface AuditLine {
  readonly id: string;
  readonly brand: string;
  readonly domain: string;
  readonly workspace: string;
  /** "India · English · 20 questions". */
  readonly setting: string;
  /** When it was run, or asked for while it has not been. */
  readonly at: string;
  readonly state: string;
  readonly published: boolean;
  /** From the start to the link; null until it is published. */
  readonly took: { readonly words: string; readonly inTime: boolean } | null;
  /** "questions drafted 24s", each from the start. */
  readonly stages: readonly string[];
  /** "236 of 240 answers"; null until the audit closed. */
  readonly answers: string | null;
  /** Answers asked for again in Live mode at minute 6. */
  readonly again: number;
  /** "ChatGPT: 60 of 60, half within 1m 10s, the last at 3m 05s". */
  readonly engines: readonly string[];
  /** Null until it is published or has stopped. */
  readonly cost: {
    readonly words: string;
    readonly gap: string;
    readonly close: boolean;
    /** DataForSEO's part, which its dashboard shows too; the models took the rest. */
    readonly data: string;
  } | null;
}

const STATES: Readonly<Record<Exclude<AuditState, 'failed'>, string>> = {
  drafting: 'Drafting questions',
  review: 'Questions to check, not run yet',
  collecting: 'Collecting answers',
  scoring: 'Scoring',
  published: 'Published',
};

const FAILURES: Readonly<Record<AuditFailure, string>> = {
  site: 'the site could not be read',
  answers: 'too few answers came back',
  paused: 'collecting was paused',
  stopped: 'an error on our side',
};

const STAGES = [
  ['drafted', 'questions drafted'],
  ['site', 'site read'],
  ['submitted', 'engines asked'],
  ['live', 'missing answers asked again'],
  ['closed', 'answers closed'],
  ['extracted', 'answers read'],
  ['pages', 'pages checked'],
  ['scored', 'scored'],
  ['published', 'published'],
  ['pdf', 'PDF printed'],
] as const satisfies readonly (readonly [keyof AuditTiming, string])[];

/** A PDF printed again this long after its report says nothing about the audit. */
const PRINTED_AGAIN_SECONDS = 3600;

function stagesOf(row: AdminAuditRow): string[] {
  const { timing } = row;
  // Questions checked first were drafted before the clock started.
  const before = row.started_at !== row.created_at ? ['drafted', 'site'] : [];
  return STAGES.flatMap(([key, words]) => {
    const at = timing[key];
    if (at === undefined || before.includes(key)) return [];
    if (key === 'pdf' && at - (timing.published ?? 0) > PRINTED_AGAIN_SECONDS) return [];
    return [`${words} ${elapsedWords(at)}`];
  });
}

function enginesOf({ timing }: AdminAuditRow): string[] {
  return ENGINES.flatMap((engine) => {
    const counts = timing.engines?.[engine];
    if (!counts) return [];
    const { requested, answered, median, last, live } = counts;
    return [
      [
        `${ENGINE_LABELS[engine]}: ${answered} of ${requested}`,
        median === null ? null : `half within ${elapsedWords(median)}`,
        last === null ? null : `the last at ${elapsedWords(last)}`,
        live > 0 ? `${live} asked again` : null,
      ]
        .filter((part) => part !== null)
        .join(', '),
    ];
  });
}

/** "7% under plan", or "as planned" when it rounds to nothing. */
export function gapWords(share: number): string {
  const percent = formatPercent(Math.abs(share), 0);
  return percent === '0%' ? 'as planned' : `${percent} ${share < 0 ? 'under' : 'over'} plan`;
}

const planOf = (row: AdminAuditRow): number => auditEstimateMicros(row.questions, PRIORITY_PRICE_MICROS);

function costOf(row: AdminAuditRow): AuditLine['cost'] {
  // The database adds it up at the end: until then it says 0.
  if (row.state !== 'published' && row.state !== 'failed') return null;
  const words = formatDollars(row.cost_micros);
  const data = formatDollars(row.cost_micros - row.model_micros);
  // One that stopped early was never going to cost its plan.
  if (row.state === 'failed') return { words, gap: 'stopped early', close: true, data };
  const { share, close } = auditCostGap(row.cost_micros, planOf(row));
  return { words, gap: gapWords(share), close, data };
}

export function auditLine(row: AdminAuditRow): AuditLine {
  const seconds = row.state === 'published' ? row.timing.published : undefined;
  return {
    id: row.id,
    brand: row.brand_name,
    domain: row.domain,
    workspace: row.workspace_name,
    setting: `${MARKET_LABELS[row.market]} · ${LANGUAGE_LABELS[row.language]} · ${row.questions} questions`,
    at: row.started_at ?? row.created_at,
    state:
      row.state === 'failed'
        ? `Did not finish: ${FAILURES[row.failure as AuditFailure] ?? FAILURES.stopped}`
        : STATES[row.state],
    published: row.state === 'published',
    took: seconds === undefined ? null : { words: elapsedWords(seconds), inTime: auditInTime(seconds) },
    stages: stagesOf(row),
    answers:
      row.answers_requested === null
        ? null
        : `${row.answers_returned ?? 0} of ${row.answers_requested} answers`,
    again: Object.values(row.timing.engines ?? {}).reduce((sum, engine) => sum + engine.live, 0),
    engines: enginesOf(row),
    cost: costOf(row),
  };
}

export interface AuditLog {
  readonly lines: readonly AuditLine[];
  /** The published audits taken together; null before there is one. */
  readonly record: {
    readonly published: number;
    readonly inTime: number;
    readonly typical: string;
    readonly longest: string;
    /** Audits that asked for missing answers again. */
    readonly again: number;
    readonly cost: string;
    readonly gap: string;
    readonly close: boolean;
  } | null;
}

export function auditLog(rows: readonly AdminAuditRow[]): AuditLog {
  const lines = rows.map(auditLine);
  const ran = rows.filter((row) => row.state === 'published' && row.timing.published !== undefined);
  const record = auditRecord(
    ran.map((row) => ({
      seconds: row.timing.published ?? 0,
      costMicros: row.cost_micros,
      plannedMicros: planOf(row),
    })),
  );
  return {
    lines,
    record: record && {
      published: ran.length,
      inTime: record.inTime,
      typical: elapsedWords(record.typicalSeconds),
      longest: elapsedWords(record.longestSeconds),
      again: lines.filter((line) => line.published && line.again > 0).length,
      cost: formatDollars(record.costMicros),
      gap: gapWords(record.cost.share),
      close: record.cost.close,
    },
  };
}

export async function fetchAuditLog(supabase: AppSupabase): Promise<AuditLog> {
  const { data, error } = await supabase.rpc('admin_audits');
  if (error) throw new Error(`The audits could not be read (${error.code ?? 'error'})`);
  return auditLog(data);
}
