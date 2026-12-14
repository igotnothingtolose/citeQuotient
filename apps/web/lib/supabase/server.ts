import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { supabaseConfig } from './config';
import type { Database } from './database';

export type AppSupabase = SupabaseClient<Database>;

/**
 * A Supabase client for Server Components, Server Actions and Route Handlers that acts as the person
 * whose session cookies came with the request (SP-05). Make a new one for every request.
 */
export async function createClient(): Promise<AppSupabase> {
  const cookieStore = await cookies();
  const { url, anonKey } = supabaseConfig();
  return createServerClient<Database>(url, anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (toSet) => {
        try {
          for (const { name, value, options } of toSet) cookieStore.set(name, value, options);
        } catch {
          // Server Components cannot set cookies. The proxy refreshes sessions before pages render,
          // and Server Actions and Route Handlers, which can, are where sessions start and end.
        }
      },
    },
  });
}
