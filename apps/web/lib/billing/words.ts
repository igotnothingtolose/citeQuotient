/** A sentence with the amounts that matter in bold, as the prototype writes its sums. */
export type Words = readonly (string | { readonly b: string })[];

export const strong = (text: string): { readonly b: string } => ({ b: text });

/** The sentence without its markup. */
export const plain = (words: Words): string =>
  words.map((part) => (typeof part === 'string' ? part : part.b)).join('');
