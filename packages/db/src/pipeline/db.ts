import { storableJson } from '@cq/core';
import type postgres from 'postgres';

/**
 * The workers' database access for the collection pipeline (step 04). It runs on the service
 * connection (`DATABASE_URL`), which bypasses row-level security, so it is for workers and tools
 * only, never the web app (S03-01).
 */

/** A connection or a transaction: anything that runs one statement. */
export type Db = postgres.ISql;

/** A connection that can open transactions. */
export type Pool = postgres.Sql;

/**
 * Runs `work` atomically: in a new transaction on a connection, or in a savepoint inside a
 * transaction the caller already holds, so these steps also compose into larger ones.
 */
export async function atomic<T>(db: Db, work: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const target = db as Partial<postgres.Sql> & Partial<postgres.TransactionSql>;
  if (typeof target.savepoint === 'function') return (await target.savepoint(work)) as T;
  if (typeof target.begin === 'function') return (await target.begin(work)) as T;
  throw new TypeError('atomic needs a connection or a transaction');
}

/** Reads in one transaction that sees one moment; inside a caller's own, as that one was begun. */
export async function atOneMoment<T>(db: Db, work: (tx: Db) => Promise<T>): Promise<T> {
  const pool = db as Partial<postgres.Sql> & Partial<postgres.TransactionSql>;
  if (typeof pool.savepoint === 'function' || typeof pool.begin !== 'function') return work(db);
  return (await pool.begin('isolation level repeatable read read only', work)) as T;
}

/**
 * A value for a jsonb column or `jsonb_to_recordset`. The words of pages and answers can hold
 * characters jsonb refuses, and so can text cut to a length, so those are dropped.
 */
export const json = (db: Db, value: unknown) => db.json(storableJson(value) as Parameters<Db['json']>[0]);

/** Times go to the database as ISO strings in UTC. */
export const iso = (at: Date): string => at.toISOString();

/** The midnight (UTC) that starts a `YYYY-MM-DD` day. */
export const startOf = (day: string): string => `${day}T00:00:00Z`;

export const HOUR_MS = 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
