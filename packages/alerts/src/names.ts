import { fold } from '@cq/extraction/text';

/*
 * Whether a name in the answers belongs to a brand the project tracks already. The new-brand queue and
 * the new-rival alert ask the same, so an alert never calls a brand new that the queue would merge.
 */

/** A tracked brand and the names it goes by. */
export interface NamedBrand {
  readonly name: string;
  readonly aliases: readonly string[];
}

const namesOf = (brand: NamedBrand): string[] => [brand.name, ...brand.aliases];
const same = (a: string, b: string): boolean => fold(a).trim() === fold(b).trim();
const squeezed = (name: string): string => fold(name).replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const wordsOf = (name: string): string[] => fold(name).split(/\s+/).filter(Boolean);

/** Whether somebody has decided on a name: it is a tracked brand's, or on the ignore list. */
export const isDecided = (
  name: string,
  known: { readonly brands: readonly NamedBrand[]; readonly ignored: readonly string[] },
): boolean => [...known.brands.flatMap(namesOf), ...known.ignored].some((each) => same(each, name));

/**
 * Whether a name is one of the brand's written together or apart ("Pipe-Loop"), or its own name cut
 * short ("Kestrel" of Kestrel Sales).
 */
export function readsLike(name: string, brand: NamedBrand): boolean {
  const joined = squeezed(name);
  if (joined.length < 3) return false;
  if (namesOf(brand).some((known) => squeezed(known) === joined)) return true;
  const words = wordsOf(name);
  const own = wordsOf(brand.name);
  return words.length < own.length && words.every((word, index) => own[index] === word);
}
