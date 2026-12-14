/** The first value of a search parameter, which Next.js gives as a string, a list or nothing. */
export function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
