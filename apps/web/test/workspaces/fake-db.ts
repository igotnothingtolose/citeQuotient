import type { AppSupabase } from '../../lib/supabase/server';

/**
 * A stand-in for the Supabase client's query builder: it records every query (table, operation,
 * filters, payload) and answers with whatever the test set for that table and operation. The web
 * integration tests run the same code against the real database; these check the logic around it.
 */

export interface DbError {
  readonly code?: string;
  readonly hint?: string;
  readonly message: string;
}

export interface Reply {
  readonly data: unknown;
  readonly error: DbError | null;
}

export type Operation = 'select' | 'insert' | 'update' | 'delete';

export interface Query {
  readonly table: string;
  readonly op: Operation;
  readonly payload?: unknown;
  /** Columns asked for: by select(), or returned after a write. */
  columns?: string;
  readonly filters: Array<readonly [method: string, column: string, value?: unknown]>;
  single?: 'single' | 'maybeSingle';
}

export interface RpcCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

type Answer = Reply | ((query: Query) => Reply);
type RpcAnswer = Reply | ((args: Record<string, unknown>) => Reply);

const OK_EMPTY: Reply = { data: [], error: null };

export function fakeDb() {
  const queries: Query[] = [];
  const rpcCalls: RpcCall[] = [];
  const answers = new Map<string, Answer[]>();
  const rpcAnswers = new Map<string, RpcAnswer>([
    // Every rate-limit count is the first in its window unless a test says otherwise.
    [
      'record_auth_attempt',
      { data: { attempts: 1, window_ends_at: new Date(Date.now() + 3600_000).toISOString() }, error: null },
    ],
  ]);

  /** Answers for `table.op`, used in order; the last one repeats. */
  function on(table: string, op: Operation, ...replies: Answer[]): void {
    answers.set(`${table}.${op}`, replies);
  }

  function onRpc(name: string, reply: RpcAnswer): void {
    rpcAnswers.set(name, reply);
  }

  function answer(query: Query): Reply {
    const list = answers.get(`${query.table}.${query.op}`);
    const next = list && list.length > 1 ? list.shift()! : list?.[0];
    const reply = typeof next === 'function' ? next(query) : (next ?? OK_EMPTY);
    if (query.single && Array.isArray(reply.data)) {
      const [first] = reply.data as unknown[];
      if (query.single === 'single' && first === undefined && !reply.error) {
        return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
      }
      return { data: first ?? null, error: reply.error };
    }
    return reply;
  }

  function builder(query: Query) {
    queries.push(query);
    const chain = {
      select(columns = '*') {
        query.columns = columns;
        return chain;
      },
      eq: (column: string, value: unknown) => filter('eq', column, value),
      neq: (column: string, value: unknown) => filter('neq', column, value),
      is: (column: string, value: unknown) => filter('is', column, value),
      not: (column: string, operator: string, value: unknown) => filter(`not.${operator}`, column, value),
      in: (column: string, value: unknown) => filter('in', column, value),
      gte: (column: string, value: unknown) => filter('gte', column, value),
      lt: (column: string, value: unknown) => filter('lt', column, value),
      or: (value: string) => filter('or', 'or', value),
      order: (column: string, value?: unknown) => filter('order', column, value),
      limit: (count: number) => filter('limit', 'limit', count),
      range: (from: number, to: number) => filter('range', 'range', [from, to]),
      single() {
        query.single = 'single';
        return chain;
      },
      maybeSingle() {
        query.single = 'maybeSingle';
        return chain;
      },
      then<T>(resolve: (reply: Reply) => T, reject?: (error: unknown) => T) {
        return Promise.resolve(answer(query)).then(resolve, reject);
      },
    };
    function filter(method: string, column: string, value?: unknown) {
      query.filters.push([method, column, value]);
      return chain;
    }
    return chain;
  }

  const from = (table: string) => ({
    select: (columns = '*') => builder({ table, op: 'select', columns, filters: [] }),
    insert: (payload: unknown) => builder({ table, op: 'insert', payload, filters: [] }),
    update: (payload: unknown) => builder({ table, op: 'update', payload, filters: [] }),
    delete: () => builder({ table, op: 'delete', filters: [] }),
  });

  const rpc = (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    const configured = rpcAnswers.get(name);
    const reply =
      typeof configured === 'function' ? configured(args) : (configured ?? { data: null, error: null });
    return {
      single: () => Promise.resolve(reply),
      then<T>(resolve: (value: Reply) => T, reject?: (error: unknown) => T) {
        return Promise.resolve(reply).then(resolve, reject);
      },
    };
  };

  const client = { from, rpc } as unknown as AppSupabase;
  /** The queries made on one table, in order. */
  const on_ = (table: string, op?: Operation) =>
    queries.filter((query) => query.table === table && (op === undefined || query.op === op));
  return { client, queries, rpcCalls, on, onRpc, queriesOn: on_ };
}

export type FakeDb = ReturnType<typeof fakeDb>;

/** A filter's value, such as the id a delete was limited to. */
export function filterValue(query: Query, method: string, column: string): unknown {
  return query.filters.find(([m, c]) => m === method && c === column)?.[2];
}
