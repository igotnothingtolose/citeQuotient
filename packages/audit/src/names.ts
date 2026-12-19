import type { StoredBrand } from '@cq/core';
import { fold } from '@cq/extraction';
import { shortName } from '@cq/onboarding/aliases';

/** Names offered at most: a person reads and confirms each one. */
const MAX_NAMES = 8;

/**
 * What an audit's answers call a brand (F8-04), for the aliases of the client made from it: the names
 * it was recognised by, and names that differ from its own only by a word of the category or of a
 * company ("Corvana Software" for Corvana), the most used first. Its own name is left out, and so is
 * anything looser: "Plum Deluxe" is not Plum.
 */
export function namesInAnswers(
  answers: readonly { readonly brands: readonly Pick<StoredBrand, 'name' | 'spans'>[] }[],
  name: string,
  category: string | null,
): string[] {
  const same = (value: string) => fold(shortName(value, category)).replace(/[^\p{L}\p{N}]/gu, '');
  const own = same(name);
  const uses = new Map<string, { name: string; answers: number }>();
  for (const answer of answers) {
    const written = new Map<string, string>();
    for (const brand of answer.brands) {
      if (same(brand.name) !== own) continue;
      for (const spelling of [brand.name, ...brand.spans.map((span) => span.alias)]) {
        const key = fold(spelling).trim();
        if (key !== '' && !written.has(key)) written.set(key, spelling);
      }
    }
    for (const [key, spelling] of written) {
      uses.set(key, {
        name: uses.get(key)?.name ?? spelling,
        answers: (uses.get(key)?.answers ?? 0) + 1,
      });
    }
  }
  uses.delete(fold(name).trim());
  return [...uses.values()]
    .sort((a, b) => b.answers - a.answers || a.name.localeCompare(b.name))
    .slice(0, MAX_NAMES)
    .map((use) => use.name);
}
