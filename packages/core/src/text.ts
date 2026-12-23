/**
 * Text that Postgres and the model providers accept: without NUL characters, and without half of an
 * emoji left where text was cut at a length. Both refuse the whole value otherwise.
 */
export const storableText = (text: string): string =>
  text.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '');

/** A JSON escape of what `storableText` drops; a backslash that is itself escaped opens none. */
const REFUSED_ESCAPE = /(?<!\\)((?:\\\\)*)\\u(?:0000|d[89a-f][\da-f]{2})/g;

/** The same for a value kept as JSON: its texts and its names, however deep they stand. */
export const storableJson = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(REFUSED_ESCAPE, '$1'));

/** The first `max` characters of a text, never ending in half of one. */
export const cutText = (text: string, max: number): string =>
  text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
