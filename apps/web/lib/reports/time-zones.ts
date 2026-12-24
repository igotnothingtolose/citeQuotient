/*
 * The time zones a report's readers can be in (step 13 section 4.3; F6-06): each gets it at 9:00 on their
 * own clock. In a file of its own, for the browser: the list is made there when somebody opens it.
 */

/** The names of today for those that most browsers still list under an old one. */
const RENAMED: Readonly<Record<string, string>> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

/** "Kolkata", "Argentina, Buenos Aires". */
export const placeOf = (zone: string): string =>
  zone.split('/').slice(1).join(', ').replaceAll('_', ' ') || zone;

/** Each region with its places, both in the order of the alphabet, for a list to choose from. */
export function timeZones(): readonly {
  readonly region: string;
  readonly zones: readonly { readonly zone: string; readonly place: string }[];
}[] {
  const regions = new Map<string, { zone: string; place: string }[]>();
  for (const listed of Intl.supportedValuesOf('timeZone')) {
    const zone = RENAMED[listed] ?? listed;
    const region = zone.split('/')[0]!;
    // UTC and the like stand under no region: there is a place for everybody.
    if (region === zone || region === 'Etc') continue;
    const places = regions.get(region) ?? [];
    places.push({ zone, place: placeOf(zone) });
    regions.set(region, places);
  }
  return [...regions]
    .map(([region, zones]) => ({
      region,
      zones: zones.sort((a, b) => a.place.localeCompare(b.place, 'en')),
    }))
    .sort((a, b) => a.region.localeCompare(b.region, 'en'));
}

/** The languages whose readers know a zone by its letters. */
const ZONE_LOCALES = ['en-IN', 'en-US', 'en-GB', 'en-AU'] as const;

/** "IST", "GMT", "EST", and a place where English has no letters for its zone: "Singapore". */
export function zoneWords(timeZone: string, at: Date): string {
  for (const locale of ZONE_LOCALES) {
    const name = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    if (name && !/^(GMT|UTC)[+-]/.test(name)) return name;
  }
  return placeOf(timeZone);
}
