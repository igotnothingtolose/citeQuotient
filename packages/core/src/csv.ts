/*
 * The CSV writer every download shares (F2-12, SP-33): the tracking screens' metrics and the
 * evidence's processed answers (step 09). It writes fields as given; what a file may carry is
 * decided by the code that builds its rows.
 */

export type CsvCell = string | number | null | undefined;

/**
 * One field: quoted when it holds a comma, a quote or a line break; text that a spreadsheet would
 * read as a formula starts with an apostrophe.
 */
export function csvField(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Number(value.toFixed(6))) : '';
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function csvLines(rows: readonly (readonly CsvCell[])[]): string {
  return `${rows.map((row) => row.map(csvField).join(',')).join('\r\n')}\r\n`;
}

/** A file name for a download: letters, digits and dashes only. */
export function csvFileName(...parts: readonly string[]): string {
  const name = parts
    .join('-')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${name || 'export'}.csv`;
}
