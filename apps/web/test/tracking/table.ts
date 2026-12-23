import type { Query, Reply } from '../workspaces/fake-db';

const sortable = (cell: unknown): string =>
  typeof cell === 'string' || typeof cell === 'number' || typeof cell === 'boolean' ? String(cell) : '';

/**
 * A table for the fake database: answers a select by applying its filters and order to the rows
 * given, as the Data API would, so a page's many reads of one table each get their own rows.
 */
export function table(rows: readonly Record<string, unknown>[]): (query: Query) => Reply {
  return (query) => {
    const matches = (row: Record<string, unknown>) =>
      query.filters.every(([method, column, value]) => {
        const cell = row[column];
        switch (method) {
          case 'eq':
            return cell === value;
          case 'neq':
            return cell !== value;
          case 'is':
            return cell === value;
          case 'not.is':
            return cell !== value;
          case 'in':
            return (value as unknown[]).includes(cell);
          case 'gte':
            return String(cell) >= String(value);
          case 'lt':
            return String(cell) < String(value);
          case 'or':
            return String(value)
              .split(',')
              .some((part) => {
                const [name = '', op, ...rest] = part.split('.');
                const wanted = rest.join('.');
                return op === 'is' ? row[name] === null : String(row[name]) === wanted;
              });
          default:
            return true;
        }
      });
    const kept = rows.filter(matches);
    // Ordered as asked: the first order() decides, later ones break ties (the sort is stable).
    const orders = query.filters.filter(([method]) => method === 'order').reverse();
    for (const [, column, options] of orders) {
      const ascending = (options as { ascending?: boolean } | undefined)?.ascending !== false;
      kept.sort((a, b) => {
        const [one, other] = [a[column], b[column]];
        const order =
          typeof one === 'number' && typeof other === 'number'
            ? one - other
            : sortable(one).localeCompare(sortable(other));
        return ascending ? order : -order;
      });
    }
    return { data: kept, error: null };
  };
}
