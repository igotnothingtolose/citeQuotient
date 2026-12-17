/*
 * When an engine answered, as the card's header writes it (step 09 section 4.1): "7 December 2026,
 * 10:42 IST", in the viewer's time zone. Stored times are UTC (CLAUDE.md rule 9); the server, which
 * knows no viewer, writes UTC and labels it, and the browser swaps in the viewer's zone.
 *
 * A zone's short name depends on the locale ("IST" in en-IN, "GMT+5:30" in en-GB), so it is taken
 * from the locale of the zone's own country for the three markets' zones (SC-03).
 */

const ZONE_NAME_LOCALES: Readonly<Record<string, string>> = {
  'Asia/Kolkata': 'en-IN',
  'Asia/Calcutta': 'en-IN',
  'Europe/London': 'en-GB',
};

function zoneNameLocale(timeZone: string): string {
  if (ZONE_NAME_LOCALES[timeZone]) return ZONE_NAME_LOCALES[timeZone];
  return timeZone.startsWith('America/') || timeZone.startsWith('US/') ? 'en-US' : 'en-GB';
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((each) => each.type === type)?.value ?? '';
}

/** "7 December 2026, 10:42 IST"; "UTC" when no zone is given. */
export function captureTime(iso: string, timeZone = 'UTC'): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return 'Capture time not given';
  const date = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(at);
  const zone = new Intl.DateTimeFormat(zoneNameLocale(timeZone), { timeZone, timeZoneName: 'short' })
    .formatToParts(at)
    .find((each) => each.type === 'timeZoneName')?.value;
  return `${part(date, 'day')} ${part(date, 'month')} ${part(date, 'year')}, ${part(date, 'hour')}:${part(date, 'minute')} ${zone ?? timeZone}`;
}
