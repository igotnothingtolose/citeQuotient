import { NEW_BRAND_PROMPTS, NEW_BRAND_SHARE, formatPercent } from '@cq/core';
import type { IgnoredItem } from '../workspaces/queue';

/*
 * What the new-brand queue's card holds and says (step 11 section 4.4). The card runs in the browser,
 * so nothing here reaches the database; `new-brands.ts` builds the view.
 */

/** A brand a name can be merged into. */
export interface BrandChoice {
  readonly id: string;
  readonly name: string;
  /** "Corvana (client)": how the list says which one it is. */
  readonly label: string;
  readonly client: boolean;
  /** A product kept apart from its brand; it has none of its own (section 4.5). */
  readonly product: boolean;
}

export interface QueueSuggestion {
  readonly action: 'rival' | 'merge' | 'ignore';
  readonly text: string;
  /** The brand to merge it into. */
  readonly brandId: string | null;
}

export interface QueueLine {
  readonly key: string;
  readonly name: string;
  /** How many of the week's answers use it; null where the week keeps no count of it. */
  readonly count: number | null;
  /** "16 (5.4%)". */
  readonly answers: string;
  readonly prompts: string;
  readonly why: string;
  readonly suggestion: QueueSuggestion;
  /** The brand its answers count for already, because its name is part of this one. */
  readonly countsFor: string | null;
  /** Probably its website: the answers cite a site by its name that nobody else's rules know. */
  readonly site: string | null;
  /** Shown because an evidence card asked for it, though it does not reach the queue. */
  readonly below: boolean;
}

/** A name of a tracked brand that counted for nobody (section 4.6: "doubtful matches go to review"). */
export interface DoubtLine {
  readonly key: string;
  readonly name: string;
  readonly text: string;
  /** Where its rules are kept: the client's card on Project setup, or the rivals'. */
  readonly card: 'aliases' | 'rivals';
}

export interface QueueView {
  /** The answers the shares are out of; null when this week's names were never counted. */
  readonly valid: number | null;
  readonly lines: readonly QueueLine[];
  readonly doubtful: readonly DoubtLine[];
  readonly ignored: readonly IgnoredItem[];
  readonly brands: readonly BrandChoice[];
  /** The name an evidence card asked about, when it is in the list. */
  readonly focus: string | null;
  /** What became of that name, when it has nothing left to decide. */
  readonly settled: string | null;
}

/** "2% of valid answers or 3 prompts": what brings a name to the queue. */
export const QUEUE_BAR = `${formatPercent(NEW_BRAND_SHARE, 0)} of valid answers or ${NEW_BRAND_PROMPTS} prompts`;

/** Where a week holds no count of a name because nobody counted it: never a zero (SP-35). */
export const NOT_COUNTED = 'Not counted';

export const times = (count: number, one: string): string => `${count} ${count === 1 ? one : `${one}s`}`;

/** What merging a name into a brand does, before anyone does it (section 4.5); no brand is picked yet at first. */
export function mergeWords(
  line: Pick<QueueLine, 'name' | 'count' | 'countsFor'>,
  brand: BrandChoice | null,
  apart: boolean,
): string {
  const { name } = line;
  const count =
    line.count === null
      ? 'answers count'
      : line.count === 1
        ? '1 answer counts'
        : `${line.count} answers count`;
  if (!brand)
    return `Merging makes “${name}” an alias, so its ${count} for the brand you pick, in past checks too.`;
  const already = line.countsFor === brand.id;
  const effect = apart
    ? `${name} becomes a brand of its own, listed under ${brand.name}. ${
        already
          ? `An answer that names only ${name} stops counting for ${brand.name}`
          : `Its ${count} for ${name}`
      }, in past checks too.`
    : already
      ? `Its ${count} for ${brand.name} already, because ${brand.name}’s name is part of it. Merging keeps it so and takes it off this list.`
      : `“${name}” becomes an alias, so its ${count} for ${brand.name}, in past checks too.`;
  // A product's names mark prompts too: it is still the client's (F2-03).
  return brand.client ? `${effect} Prompts that contain it are branded from their next check.` : effect;
}
