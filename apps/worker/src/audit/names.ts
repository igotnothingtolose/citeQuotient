import type { JsonRequest, LlmCall, LlmOutcome } from '@cq/extraction';
import {
  nameCheckRequest,
  namesToCheck,
  readNameChecks,
  suggestAliases,
  withNameChecks,
  type AliasSuggestion,
} from '@cq/onboarding';
import { askModel } from '../extract/ask';

/**
 * The names the brands of an audit go by, so they are found in the answers (F1-01, F4-01; section
 * 4.9): guided setup's suggestions, with the model's check of which are everyday words ("Spark",
 * "Notion", which then need a word of the category nearby) and how each is written in Devanagari. In
 * an audit nobody confirms them, so a name the model could not check counts only with its capitals.
 */

export interface NamedBrand {
  readonly name: string;
  /** Other spellings already seen in the answers. */
  readonly answerNames?: readonly string[];
  readonly site?: string | null;
  /** Its home page's title. */
  readonly title?: string | null;
}

export interface BrandNames {
  /** The names of each brand, in the order the brands were given. */
  readonly names: readonly (readonly AliasSuggestion[])[];
  readonly calls: readonly LlmCall[];
}

/** `private.add_setup_aliases` takes 40 for one brand. */
const MAX_PER_BRAND = 40;
/** And one request to the model as many, over every brand. */
const MAX_ASKED = 40;

const withCapitals = (suggestion: AliasSuggestion): AliasSuggestion => ({
  ...suggestion,
  matchCase: suggestion.matchCase || /\p{Lu}/u.test(suggestion.alias),
});

export async function brandNames(
  brands: readonly NamedBrand[],
  category: string,
  options: {
    readonly call: ((request: JsonRequest) => Promise<LlmOutcome>) | null;
    readonly onFailure: (reason: string) => void;
    readonly withinMs: number;
  },
): Promise<BrandNames> {
  const perBrand = brands.map((brand) => namesToCheck({ ...brand, category }));
  const asked = [...new Set(perBrand.flat())].slice(0, MAX_ASKED);
  const checks = await askModel({
    ...options,
    request: nameCheckRequest(asked, category),
    read: (json) => readNameChecks(json, asked),
  });
  const names = brands.map((brand, index) => {
    const suggestions = suggestAliases({ ...brand, category });
    if (checks.value === null) return suggestions.map(withCapitals).slice(0, MAX_PER_BRAND);
    const own = new Set(perBrand[index]);
    return withNameChecks(
      suggestions,
      checks.value.filter((check) => own.has(check.name)),
      category,
    ).slice(0, MAX_PER_BRAND);
  });
  return { names, calls: checks.calls };
}
