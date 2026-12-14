/** A CSV cell: written as Python's csv module writes it (None as empty, numbers with str()). */
export type CsvValue = string | number | null | undefined;
export type CsvRow = Readonly<Record<string, CsvValue>>;

/** Python's QUOTE_MINIMAL with the excel dialect: quote a field holding a comma, a quote or a line end. */
function quote(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function cell(value: CsvValue): string {
  return value === null || value === undefined ? '' : String(value);
}

/**
 * The bytes `run_test.py` writes with `csv.DictWriter` and `encoding="utf-8-sig"`: a byte-order
 * mark (so Excel shows Hindi correctly), the header row, then one CRLF-terminated line per row.
 */
export function toCsv(rows: readonly CsvRow[], fields: readonly string[]): string {
  const lines = [fields.map(quote), ...rows.map((row) => fields.map((field) => quote(cell(row[field]))))];
  return `\ufeff${lines.map((line) => `${line.join(',')}\r\n`).join('')}`;
}
