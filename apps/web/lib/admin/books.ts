import { monthlyBooksObjectKey } from '@cq/adapters/storage';
import { plural } from '@cq/audit';
import { addDays, addMonths, dayOf, longDay, monthName } from '@cq/billing';
import { PRODUCT } from '@cq/ui/brand';
import { fileSize } from '../reports/archive';
import type { StreamedFiles } from '../storage';
import type { AdminBooksRow } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { json, type Caller } from '../workspaces/api';
import { storedZip } from '../zip';
import { isPlatformAdmin } from './ops';

/*
 * The books of each month, which one of us downloads and sends to our accountant (step 15 section 4.3; F8-15).
 * The worker makes them. Read with the founder's own session; the database function checks again that the
 * caller is a founder (SP-31).
 */

/** Two nights after a month its books are there, unless something is wrong. */
const NIGHTS = 2;

export interface MonthBooks {
  /** "2026-12" */
  readonly key: string;
  /** "December 2026" */
  readonly month: string;
  readonly invoices: number;
  readonly creditNotes: number;
  /** Null until its file is made. */
  readonly file: { readonly href: string; readonly size: string; readonly madeAt: string } | null;
  /** What it waits for until then, and whether one of us has to look. */
  readonly waits: { readonly words: string; readonly wrong: boolean } | null;
}

async function readBooks(supabase: AppSupabase): Promise<AdminBooksRow[]> {
  const { data, error } = await supabase.rpc('admin_books');
  if (error || !data) throw new Error(`The monthly books could not be read (${error?.code ?? 'error'})`);
  return data;
}

/** The months with something in their books, the latest first. */
export const fetchBooks = async (supabase: AppSupabase, now: Date): Promise<MonthBooks[]> =>
  (await readBooks(supabase)).map((row) => ({
    key: row.month,
    month: monthName(row.month),
    invoices: row.invoices,
    creditNotes: row.credit_notes,
    file:
      row.made_at === null
        ? null
        : { href: `/api/admin/books/${row.month}`, size: fileSize(row.bytes ?? 0), madeAt: row.made_at },
    waits: row.made_at === null ? waitsFor(row, now) : null,
  }));

function waitsFor({ month, unprinted }: AdminBooksRow, now: Date): MonthBooks['waits'] {
  const next = addMonths(`${month}-01`, 1);
  const today = dayOf(now);
  if (today < next) return { words: `Made in the night of ${longDay(next)}`, wrong: false };
  const wrong = today >= addDays(next, NIGHTS);
  if (unprinted > 0) return { words: `Waits for ${plural(unprinted, 'PDF')}`, wrong };
  return wrong
    ? { words: 'Not made yet: see the alerts, and when it was last compared with Razorpay', wrong }
    : { words: 'Made at 03:30 in India, once it is compared with Razorpay', wrong };
}

/** One month's file for a founder: GET /api/admin/books/:month. For anyone else it does not exist (SP-31). */
export async function booksDownload(
  { supabase, userId }: Caller,
  month: string,
  store: StreamedFiles | null,
): Promise<Response> {
  if (!userId) return json(401, { error: 'not_signed_in' });
  let made: AdminBooksRow | undefined;
  try {
    if (await isPlatformAdmin(supabase, userId))
      made = (await readBooks(supabase)).find((row) => row.month === month && row.made_at !== null);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Reading the monthly books failed');
    return json(500, { error: 'unavailable' });
  }
  if (!made) return json(404, { error: 'not_found' });
  const name = `${PRODUCT.name} books ${month}.zip`;
  return storedZip(store, { key: monthlyBooksObjectKey(month), bytes: made.bytes, name, plain: name });
}
