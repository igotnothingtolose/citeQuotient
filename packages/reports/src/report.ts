import type { Figure } from '@cq/audit';
import type { Engine, Language, Market, PhraseCount, TileMetric, Verdict, VerdictPill } from '@cq/core';

/**
 * A client report as it is frozen (step 13 sections 4.2 and 4.4; F6-03, F6-04, F6-07, SP-27): every
 * number as the metric layer gave it and every word around it, in the order its pages show them. The
 * link, the app and the PDF are drawn from this alone, so checks that come in later change nothing in a
 * report that has gone out. Its client can read all of it, so nothing goes in that is for the agency only.
 */

/** A value beside the period before (DR-02, F2-11). */
export interface Compared {
  readonly now: Figure;
  /** Null when there is no period before to compare with (F6-14). */
  readonly before: Figure | null;
  /** "+3.0 points", "0.2 places higher", "no change"; null without a value on both sides. */
  readonly change: string | null;
  readonly verdict: Verdict | null;
  readonly pill: VerdictPill | null;
}

export interface MetricLine extends Compared {
  readonly metric: TileMetric;
  readonly label: string;
  /** What the value rests on: "1,176 valid answers of 1,200". */
  readonly basis: string | null;
}

export interface EngineLine extends Compared {
  readonly engine: Engine;
}

/** A tracked question, with its language so that it is read and set as what it is. */
export interface AskedQuestion {
  readonly text: string;
  readonly language: Language;
}

/** A question the client won or lost, and where (F6-13). */
export interface MovedQuestion extends AskedQuestion {
  readonly engines: readonly {
    readonly engine: Engine;
    /** The link of an answer that shows it; null when there is none to open. */
    readonly answer: string | null;
  }[];
}

/** Wins and losses, counted in pairs of a question and an engine. */
export interface Moves {
  /** Pairs with an answer in both periods; without any there is nothing to count. */
  readonly compared: number;
  readonly won: number;
  readonly lost: number;
  readonly unsettled: number;
  readonly wins: readonly MovedQuestion[];
  readonly losses: readonly MovedQuestion[];
}

/** How AI describes one brand over the period (F6-04). */
export interface BrandLine {
  readonly name: string;
  readonly client: boolean;
  readonly share: Figure;
  readonly positive: Figure;
  /** Quoted word for word, each with the answers that use it. */
  readonly phrases: readonly PhraseCount[];
}

/** A claim about the client that its confirmed facts contradict (F2-14). */
export interface WrongFactLine {
  /** "Price". */
  readonly field: string;
  /** What the engine said, in its own words: "₹499 a month". */
  readonly claim: string;
  readonly engine: Engine;
  /** No run of the latest answers says it. */
  readonly gone: boolean;
  /** "in 3 of 3 runs on 26 Nov", or "last seen on 19 Nov". */
  readonly note: string;
  readonly answer: string | null;
}

/** The questions that name the client, apart from every headline number (F2-04, F6-04). */
export interface BrandedBlock {
  readonly questions: readonly AskedQuestion[];
  /** "136 of 140", with the lowest and highest run as its range. */
  readonly named: Figure;
  /** "97%". */
  readonly namedShare: string | null;
  readonly positive: Figure;
  readonly phrases: readonly PhraseCount[];
  /** Null when there were no confirmed facts to compare the answers with (SP-35). */
  readonly wrong: readonly WrongFactLine[] | null;
}

export interface CitedPageLine {
  readonly url: string;
  /** The address as people write it: "corvana.com/pricing". */
  readonly label: string;
  readonly answers: number;
  readonly engines: number;
  /** Answers more or fewer than in the period before; null when there is none. */
  readonly change: number | null;
  readonly verdict: Verdict | null;
}

export interface CitedBlock {
  /** The client's own pages among everything the answers cite. */
  readonly share: Compared;
  readonly pages: readonly CitedPageLine[];
  /** Its other pages that answers cite. */
  readonly more: number;
}

export interface ActionLine {
  readonly title: string;
  readonly owner: string | null;
  /** "3 Nov". */
  readonly done: string;
  readonly status: 'done' | 'measuring' | 'won';
  /** "Until 20 Dec", "Confirmed 13 Nov". */
  readonly note: string | null;
}

export interface ActionsBlock {
  /** Finished in the period, and confirmed as won in it. */
  readonly done: number;
  readonly won: number;
  readonly lines: readonly ActionLine[];
  /** Those not listed. */
  readonly more: number;
  /** What is under way or up next: "Publish a comparison page (to do, due 10 Jan)". */
  readonly next: readonly string[];
}

/** What moved on an action's target questions, never that the action moved it (F6-16). */
export interface BeforeAfterLine {
  readonly title: string;
  readonly done: string;
  readonly questions: number;
  /** "17 of 288 runs (5.9%)". */
  readonly before: string;
  readonly after: string;
  readonly verdict: Verdict;
  readonly pill: VerdictPill;
  /** The two shares once there is a verdict: what the summary may say of them. */
  readonly shares: { readonly before: string; readonly after: string } | null;
}

export interface TrendWeek {
  /** The day its questions were asked, `YYYY-MM-DD`: where it stands on the axis. */
  readonly on: string;
  /** Null where the week has no number: the line breaks there (F6-14). */
  readonly value: number | null;
  readonly low: number | null;
  readonly high: number | null;
  readonly text: string;
  readonly range: string | null;
}

export interface ReportTrend {
  readonly weeks: readonly TrendWeek[];
  /** The report's own days, shaded: the first, and the last the axis reaches. */
  readonly from: string;
  readonly to: string;
  /** What the shaded days are called: "November". */
  readonly period: string;
  /** What the band around the line is, in words. */
  readonly band: string;
  /** The chart in a sentence, for whoever cannot see it. */
  readonly label: string;
}

/** Something that happened, dated, with its letter on the chart. */
export interface ReportEvent {
  readonly letter: string;
  readonly on: string;
  /** "14 Oct". */
  readonly day: string;
  readonly text: string;
}

/** Why the summary is ours and not the model's (F6-08, F6-09). */
export const SUMMARY_PROBLEMS = {
  number: 'The AI wrote a number that is not in this report.',
  phrase: 'The AI quoted words that no stored answer uses.',
  change: 'The AI described a change that this report does not show.',
  cause: 'The AI claimed a cause, which the numbers cannot prove.',
  rank: 'The AI ranked something, which this report does not do.',
  form: 'The AI’s summary was not three to five plain sentences.',
  no_model: 'No AI model was available to write the summary.',
} as const;
export type SummaryProblem = keyof typeof SUMMARY_PROBLEMS;

export interface ReportSummary {
  readonly by: 'model' | 'template';
  readonly sentences: readonly string[];
  /** Why the template's sentences stand here; null for a model's own that passed every check. */
  readonly instead: SummaryProblem | null;
}

interface FrozenReport {
  readonly version: 1;
  /** Its first day, and the day after its last. */
  readonly from: string;
  readonly to: string;
  /** Made while its period was still running. */
  readonly soFar: boolean;
  /** The first of its kind, with nothing before it to compare with (F6-14). */
  readonly baseline: boolean;
  readonly madeAt: string;
  /** Its name in the archive and on the tab: "November 2026 report". */
  readonly title: string;
  /** The client as its project is called, and as a sentence calls it: "Corvana CRM", "Corvana". */
  readonly client: string;
  readonly short: string;
  /** Whose clock its dates are read on. */
  readonly market: Market;
  readonly eyebrow: string;
  readonly headline: string;
  readonly subline: string;
  /** "25 questions that don’t name Corvana, on 4 engines, 3 runs each". */
  readonly asked: string;
  readonly summary: ReportSummary;
  /** The headings of what is compared: "November" and "October". */
  readonly periods: { readonly now: string; readonly before: string };
  readonly metrics: readonly MetricLine[];
  readonly trend: ReportTrend;
  readonly events: readonly ReportEvent[];
  /** The links of the answers its pages open. No other answer can be read through it (S09-13). */
  readonly evidence: readonly string[];
}

/** The full report of a month: four A4 pages (F6-03, F6-04, DR-01). */
export interface MonthlyReport extends FrozenReport {
  readonly kind: 'monthly';
  /** "Based on 1,176 answers in November and 1,471 in October, …". */
  readonly basis: string;
  readonly engines: readonly EngineLine[];
  readonly engineNote: string;
  /** Null in a baseline report. */
  readonly moves: Moves | null;
  readonly brands: readonly BrandLine[];
  readonly brandNote: string;
  /** Null when no tracked question names the client. */
  readonly branded: BrandedBlock | null;
  readonly cited: CitedBlock;
  readonly actions: ActionsBlock;
  readonly beforeAfter: readonly BeforeAfterLine[];
  readonly method: readonly string[];
}

/** The summary of a week, on one screen (F6-03). */
export interface WeeklyReport extends FrozenReport {
  readonly kind: 'weekly';
  readonly counts: {
    /** Null when no pair could be compared with the week before. */
    readonly won: number | null;
    readonly lost: number | null;
    readonly done: number;
  };
  /** The path of the client's live view when this was made, on the report's own site; null without one. */
  readonly liveView: string | null;
}

export type ClientReport = MonthlyReport | WeeklyReport;

/** Why a report could not be made, by the key its row keeps, in words for the agency. */
export const REPORT_FAILURES = {
  no_client: 'This project has no client brand yet, so there is nobody to report on.',
  no_answers: 'No answers came back in this period, so there is nothing to report.',
  not_tracked:
    'This project was not tracked any more when its report was to be made. Generate it once the project goes on.',
  went_wrong: 'Something went wrong while this report was made. Generate it again in a few minutes.',
} as const;
export type ReportFailure = keyof typeof REPORT_FAILURES;

/** A stored report, when this version of the pages can draw it; null for anything else. */
export function readClientReport(stored: unknown): ClientReport | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const { version, kind } = stored as Partial<ClientReport>;
  return version === 1 && (kind === 'monthly' || kind === 'weekly') ? (stored as ClientReport) : null;
}
