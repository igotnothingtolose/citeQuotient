import type postgres from 'postgres';
import { PEOPLE, type PersonKey } from './data';

/**
 * Seeded people are real Supabase Auth accounts, created through Auth's admin API so they can
 * sign in like anyone else (the RLS suite signs in as two of them). Email addresses are marked
 * confirmed; each account's password is set to the demo password on every run.
 */

interface AdminTarget {
  readonly supabaseUrl: string;
  readonly serviceRoleKey: string;
}

async function admin(target: AdminTarget, method: 'POST' | 'PUT', path: string, body: unknown) {
  const headers: Record<string, string> = {
    apikey: target.serviceRoleKey,
    'content-type': 'application/json',
  };
  // A legacy service-role key is a JWT and also goes in Authorization; a new secret key does not.
  if (target.serviceRoleKey.startsWith('eyJ')) headers.authorization = `Bearer ${target.serviceRoleKey}`;
  const response = await fetch(new URL(path, target.supabaseUrl), {
    method,
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Supabase Auth ${method} ${path} answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as { id: string };
}

export async function ensurePeople(
  sql: postgres.Sql,
  target: AdminTarget,
  password: string,
): Promise<Record<PersonKey, string>> {
  const ids: Partial<Record<PersonKey, string>> = {};
  for (const [key, person] of Object.entries(PEOPLE) as [PersonKey, (typeof PEOPLE)[PersonKey]][]) {
    const account = { password, email_confirm: true, user_metadata: { full_name: person.name } };
    const [existing] = await sql<{ id: string }[]>`
      select id from auth.users where lower(email) = ${person.email.toLowerCase()}`;
    const user = existing
      ? await admin(target, 'PUT', `/auth/v1/admin/users/${existing.id}`, account)
      : await admin(target, 'POST', '/auth/v1/admin/users', { email: person.email, ...account });
    ids[key] = user.id;
  }
  return ids as Record<PersonKey, string>;
}
