/**
 * Text that Postgres and the model providers accept: without NUL characters, and without half of an
 * emoji left where text was cut at a length. Both refuse the whole value otherwise.
 */
export const storableText = (text: string): string =>
  text.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '');

/** The first `max` characters of a text, never ending in half of one. */
export const cutText = (text: string, max: number): string =>
  text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
