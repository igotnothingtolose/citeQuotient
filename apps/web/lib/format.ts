/**
 * Dates as the prototype writes them ("22 Dec 2026"). Times are stored in UTC and shown in UTC,
 * labelled, so the server and the browser always agree (CLAUDE.md rule 9).
 */
const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'UTC',
});

export function formatDate(iso: string | Date): string {
  return DATE.format(typeof iso === 'string' ? new Date(iso) : iso);
}

export function formatDateTime(iso: string | Date): string {
  return `${DATE_TIME.format(typeof iso === 'string' ? new Date(iso) : iso)} UTC`;
}

const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** A day beside others of this year: "20 Dec", or "10 Jan 2027" in another year than `now`. */
export function formatDay(iso: string, now: Date): string {
  const day = new Date(iso);
  return (day.getUTCFullYear() === now.getUTCFullYear() ? DAY_MONTH : DATE).format(day);
}

/** Days as a range, `to` left out: "6 Nov to 5 Dec 2026", "20 Dec 2026 to 18 Jan 2027". */
export function formatDays(from: string, to: string): string {
  const first = new Date(from);
  const last = new Date(Date.parse(to) - 86_400_000);
  const start = first.getUTCFullYear() === last.getUTCFullYear() ? DAY_MONTH : DATE;
  return `${start.format(first)} to ${DATE.format(last)}`;
}

/** Up to two initials, for avatars: "Asha Rao" → "AR", "asha@example.com" → "A". */
export function initials(nameOrEmail: string): string {
  const words = nameOrEmail
    .split('@')[0]!
    .split(/[\s._-]+/)
    .filter(Boolean);
  return (
    words
      .slice(0, 2)
      .map((word) => [...word][0]!.toUpperCase())
      .join('') || '?'
  );
}

const AVATAR_COLOURS = ['#3a49b8', '#205a85', '#5b4a8a', '#2f6b4f', '#8a4a2f', '#6b5b2f', '#7a3e66'];

/** A steady colour per person or workspace, from its id. */
export function avatarColour(id: string): string {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return AVATAR_COLOURS[hash % AVATAR_COLOURS.length]!;
}
