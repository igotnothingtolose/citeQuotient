import type {
  Device,
  FixEvidence,
  FixStatus,
  Language,
  Market,
  MetricRow,
  PeriodCheck,
  ReportPeriod,
  RhoByEngine,
  StoredClaim,
  StoredRun,
} from '@cq/core';

/** What a report is made from. The worker reads it from the database; nothing here reaches out. */

/** One requested run of a check, with what a report needs beyond its numbers. */
export interface ReportRun extends StoredRun {
  /** The link its answer opens by; null when no answer came back. */
  readonly link_id: string | null;
  /** What it says of the client, against the client's confirmed facts. */
  readonly claims: readonly StoredClaim[];
}

/** A closed check, under its question as it is asked now. */
export interface ReportCheck extends PeriodCheck<ReportRun> {
  /** Its question named the client when the check was opened (F2-03). */
  readonly branded: boolean;
}

export interface ReportQuestion {
  readonly id: string;
  readonly text: string;
  readonly language: Language;
}

/** An action of the fix list, with its before and after as the list shows it (S12-05). */
export interface ReportFix {
  readonly title: string;
  readonly status: FixStatus;
  readonly owner: string | null;
  readonly due_on: string | null;
  readonly done_at: string | null;
  readonly won_at: string | null;
  /** Its target questions that do not name the client (F2-04). */
  readonly questions: number;
  readonly evidence: FixEvidence | null;
}

export interface ReportInput {
  readonly period: ReportPeriod;
  /** Asked for by a person before its period was over. */
  readonly soFar: boolean;
  readonly madeAt: Date;
  readonly project: { readonly name: string; readonly market: Market; readonly device: Device };
  /** The client's brand, named as a sentence names it. */
  readonly client: { readonly id: string; readonly short: string };
  /** Every question its checks and cells belong to, as they are asked now. */
  readonly questions: readonly ReportQuestion[];
  /**
   * The metric layer's stored rows: the weeks of the trend (the headline's share of voice and the
   * markers), the week's tiles, and the cells of the period and of the one before.
   */
  readonly rows: readonly MetricRow[];
  /** The last day each checked week was asked on, by the week's Monday. */
  readonly checkedOn: ReadonlyMap<string, string>;
  readonly fixes: readonly ReportFix[];
}

export interface MonthlyInput extends ReportInput {
  readonly rivals: readonly { readonly id: string; readonly name: string }[];
  /** The closed checks scheduled in the period, and in the one before; none there makes a baseline. */
  readonly checks: readonly ReportCheck[];
  readonly before: readonly ReportCheck[];
  /** The client has confirmed facts, so claims about it could be checked. */
  readonly facts: boolean;
  readonly rho?: RhoByEngine;
  /** Says when two addresses are one page, as the Sources screen does. */
  readonly pageKey?: (url: string) => string;
}

export interface WeeklyInput extends ReportInput {
  /** The path of the client's live view, when it has one. */
  readonly liveView: string | null;
}
