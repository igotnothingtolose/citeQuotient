/** Form fields, checked on the server: every Server Action is a public endpoint. */

/** Supabase Auth's minimum, set the same in config.toml and on hosted projects (decision S03-16). */
export const MIN_PASSWORD_LENGTH = 8;
/** bcrypt, which Supabase Auth uses, reads only the first 72 bytes. */
export const MAX_PASSWORD_LENGTH = 72;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

export function parseName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 100 && !/\p{Cc}/u.test(name) ? name : null;
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export type PasswordProblem = 'short' | 'long' | null;

export function passwordProblem(password: string): PasswordProblem {
  if (password.length < MIN_PASSWORD_LENGTH) return 'short';
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_LENGTH) return 'long';
  return null;
}
