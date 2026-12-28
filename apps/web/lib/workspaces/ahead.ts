import { notFound } from 'next/navigation';
import { createClient, type AppSupabase } from '../supabase/server';
import { isUuid } from './ids';

/**
 * Reads that start before a page knows whether the person may see it, so that they travel beside the
 * checks of access instead of after them: each trip to the database costs about 20 ms, however small
 * the question.
 *
 * Starting early decides nothing. A page awaits requireWorkspace (and requireProject) first and what it
 * read ahead only then, so a redirect, a 404 or "no access" always wins over whatever the read brought.
 * The reads run with the person's own session: row-level security answers them, not the page (SP-05).
 * Only reads belong here, never a write.
 */
export function ahead<T>(read: () => Promise<T>): Promise<T> {
  const started = read();
  // For somebody without access nobody awaits it, and its refusal must not bring the server down. A
  // page that does await it still gets the error.
  started.catch(() => undefined);
  return started;
}

/** The same for reads by the ids of the page's address, as the database writes them; a malformed one asks nothing. */
export function aheadOf<Ids extends Readonly<Record<string, string>>, T>(
  ids: Ids,
  read: (supabase: AppSupabase, ids: Ids) => Promise<T>,
): Promise<T> {
  return ahead(async () => {
    if (!Object.values(ids).every(isUuid)) notFound();
    const written = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, id.toLowerCase()]));
    return read(await createClient(), written as Ids);
  });
}
