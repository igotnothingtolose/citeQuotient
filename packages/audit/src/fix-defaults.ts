/**
 * How bad each kind of finding is, how sure we are the fix helps, and how much work it takes (step 10
 * section 4.3; F1-11): the one table to review and change. It is anchored to the requirements' three
 * examples: OAI-SearchBot let back in scores 0.675 over 20 questions, a listing on a page cited for 6
 * questions on 2 engines 0.120, and a comparison page for 4 questions on 2 engines 0.070.
 *
 * Severity and effort run from 1 to 3, confidence from 0 to 1.
 */
export interface FixWeights {
  readonly severity: number;
  readonly confidence: number;
  readonly effort: number;
}

/** The kinds of fix an audit proposes, from its findings. */
export const FIX_KINDS = [
  'unblock_crawler',
  'get_listed',
  'comparison_page',
  'correct_fact',
  'add_faq',
] as const;
export type FixKind = (typeof FIX_KINDS)[number];

export const FIX_WEIGHTS: Readonly<Record<Exclude<FixKind, 'unblock_crawler'>, FixWeights>> = {
  get_listed: { severity: 2, confidence: 0.8, effort: 2 },
  comparison_page: { severity: 2, confidence: 0.7, effort: 2 },
  // A wrong price costs a sale wherever it is told, and the site's own page is quick to put right.
  correct_fact: { severity: 3, confidence: 0.9, effort: 1 },
  // Structured data is cheap and helps engines read a page; on its own it seldom changes an answer.
  add_faq: { severity: 1, confidence: 0.2, effort: 1 },
};

/**
 * A blocked crawler costs what the crawler decides (section 4.2). OAI-SearchBot and Googlebot decide
 * whether a page can be shown at all; Google-Extended decides Gemini's grounding; GPTBot only
 * OpenAI's training, which many sites block on purpose.
 */
export const CRAWLER_WEIGHTS: Readonly<Record<string, FixWeights>> = {
  'OAI-SearchBot': { severity: 3, confidence: 0.9, effort: 1 },
  Googlebot: { severity: 3, confidence: 0.9, effort: 1 },
  'Google-Extended': { severity: 2, confidence: 0.6, effort: 1 },
  GPTBot: { severity: 1, confidence: 0.3, effort: 1 },
};

/** The fixes a report lists (F1-11). */
export const FIXES_SHOWN = 5;

export const EFFORT_LABELS: Readonly<Record<number, string>> = { 1: 'Low', 2: 'Medium', 3: 'High' };
