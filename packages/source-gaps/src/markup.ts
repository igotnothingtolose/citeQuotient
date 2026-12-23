import { SCHEMA_TYPES, type SchemaType } from './stored';

/**
 * What a page's structured data says (step 12 section 4.4; F5-07, F5-08, F5-15): our own reading of
 * the JSON-LD blocks the page fetcher keeps as their publisher wrote them. A block can be any JSON at
 * all, so nothing is taken for granted: types may be full addresses or short names, one or several,
 * and what matters may sit deep inside an `@graph`.
 */

/** schema.org's narrower types that say the same thing: a `Dentist` is a `LocalBusiness`. */
const LOCAL_BUSINESSES = [
  'LocalBusiness',
  'AnimalShelter',
  'Attorney',
  'AutomotiveBusiness',
  'AutoDealer',
  'AutoRepair',
  'BeautySalon',
  'BookStore',
  'CafeOrCoffeeShop',
  'ChildCare',
  'ClothingStore',
  'DaySpa',
  'Dentist',
  'DryCleaningOrLaundry',
  'Electrician',
  'ElectronicsStore',
  'EmergencyService',
  'EmploymentAgency',
  'EntertainmentBusiness',
  'ExerciseGym',
  'FinancialService',
  'Florist',
  'FoodEstablishment',
  'FurnitureStore',
  'GeneralContractor',
  'GroceryStore',
  'HairSalon',
  'HealthAndBeautyBusiness',
  'HealthClub',
  'HomeAndConstructionBusiness',
  'HomeGoodsStore',
  'Hotel',
  'InsuranceAgency',
  'JewelryStore',
  'LegalService',
  'LodgingBusiness',
  'MedicalBusiness',
  'MedicalClinic',
  'MobilePhoneStore',
  'Optician',
  'Pharmacy',
  'Physician',
  'Plumber',
  'ProfessionalService',
  'RealEstateAgent',
  'Restaurant',
  'SelfStorage',
  'ShoeStore',
  'ShoppingCenter',
  'SportsActivityLocation',
  'Store',
  'TouristInformationCenter',
  'TravelAgency',
] as const;

const COUNTS_AS: Readonly<Record<SchemaType, readonly string[]>> = {
  // A local business is an organisation, so its markup says who the company is as well.
  Organization: [
    'Organization',
    'Corporation',
    'EducationalOrganization',
    'MedicalOrganization',
    'NewsMediaOrganization',
    'NGO',
    'OnlineBusiness',
    'OnlineStore',
    ...LOCAL_BUSINESSES,
  ],
  Product: ['Product', 'IndividualProduct', 'ProductGroup', 'ProductModel', 'SomeProducts', 'Vehicle'],
  SoftwareApplication: ['SoftwareApplication', 'MobileApplication', 'VideoGame', 'WebApplication'],
  FAQPage: ['FAQPage'],
  LocalBusiness: LOCAL_BUSINESSES,
};

const TYPES_OF = new Map<string, SchemaType[]>();
for (const type of SCHEMA_TYPES)
  for (const name of COUNTS_AS[type])
    TYPES_OF.set(name.toLowerCase(), [...(TYPES_OF.get(name.toLowerCase()) ?? []), type]);

/** A hostile page cannot make the reader dig for ever. */
const MAX_DEPTH = 12;
const MAX_NODES = 5000;

function eachNode(jsonLd: readonly unknown[], visit: (node: Record<string, unknown>) => void): void {
  const waiting = jsonLd.map((value) => ({ value, depth: 0 }));
  for (let read = 0; read < waiting.length && read < MAX_NODES; read += 1) {
    const { value, depth } = waiting[read]!;
    if (typeof value !== 'object' || value === null || depth > MAX_DEPTH) continue;
    if (!Array.isArray(value)) visit(value as Record<string, unknown>);
    for (const child of Object.values(value))
      if (typeof child === 'object' && child !== null) waiting.push({ value: child, depth: depth + 1 });
  }
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [value]);

/** "https://schema.org/FAQPage", "schema:FAQPage" and "FAQPage" are one type. */
const localName = (type: string): string => type.trim().replace(/^.*[/#:]/, '');

/** The types a site check looks for, wherever they stand in a page's structured data. */
export function schemaTypes(jsonLd: readonly unknown[]): Set<SchemaType> {
  const found = new Set<SchemaType>();
  eachNode(jsonLd, (node) => {
    for (const type of listOf(node['@type']))
      if (typeof type === 'string')
        for (const counted of TYPES_OF.get(localName(type).toLowerCase()) ?? []) found.add(counted);
  });
  return found;
}

/** The publisher says that a reader has to pay for some of the page (`isAccessibleForFree`). */
export function behindPaywall(jsonLd: readonly unknown[]): boolean {
  let paid = false;
  eachNode(jsonLd, (node) => {
    const free = node.isAccessibleForFree;
    if (
      free === false ||
      (typeof free === 'string' && /^(?:https?:\/\/schema\.org\/)?false$/i.test(free.trim()))
    )
      paid = true;
  });
  return paid;
}

// When a page was last updated ---------------------------------------------------------------------

/**
 * A date written so that it can be read only one way: ISO 8601, or with the month in letters.
 * "03/04/2026" is April to some publishers and March to others, so it says nothing. Without a time
 * zone it is taken as UTC, wherever the server stands.
 */
function readDate(value: string): Date | null {
  const text = value.trim();
  const iso = /^\d{4}-\d{2}(?:-\d{2})?(?:[T ]\d{2}:\d{2}|$)/.test(text);
  if (!iso && !/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(text)) return null;
  const whole = !text.includes(':') && iso;
  const zoned = whole || /(?:z|gmt|utc|[+-]\d{2}:?\d{2})$/i.test(text);
  const date = new Date(zoned ? text : `${text}${iso ? 'Z' : ' UTC'}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Every `dateModified` in a page's structured data. */
function modifiedDates(jsonLd: readonly unknown[]): Date[] {
  const dates: Date[] = [];
  eachNode(jsonLd, (node) => {
    for (const value of listOf(node.dateModified)) {
      const date = typeof value === 'string' ? readDate(value) : null;
      if (date) dates.push(date);
    }
  });
  return dates;
}

/** A `Last-Modified` within this long of the request is the server's clock, not the page's date. */
export const SERVER_CLOCK_MS = 60 * 60 * 1000;
const FIRST_WEB_PAGE = Date.UTC(1991, 7, 6);
const DAY_MS = 86_400_000;

export interface PageDates {
  /** The server's `Last-Modified`, null when it sent none. */
  readonly lastModified: Date | null;
  readonly fetchedAt: Date;
  /** The page's structured data; null when only its text reached us. */
  readonly jsonLd: readonly unknown[] | null;
}

export interface PageUpdated {
  /** The later of the dates the page gives; null when it gives none, which is never read as old. */
  readonly updated: Date | null;
  readonly from: 'header' | 'schema' | null;
}

/**
 * When a page was last updated, by its `Last-Modified` header and any `dateModified` in its schema
 * (F5-08). Of two dates the later one counts, so a page is only called old when everything it says
 * agrees. Many servers stamp the moment of the request on every page: that is no date at all, and
 * neither is one in the future.
 */
export function pageUpdated({ lastModified, fetchedAt, jsonLd }: PageDates): PageUpdated {
  const asked = fetchedAt.getTime();
  const usable = (date: Date): boolean =>
    date.getTime() >= FIRST_WEB_PAGE && date.getTime() <= asked + DAY_MS;
  const header =
    lastModified !== null &&
    usable(lastModified) &&
    Math.abs(asked - lastModified.getTime()) >= SERVER_CLOCK_MS
      ? lastModified
      : null;
  const schema =
    modifiedDates(jsonLd ?? [])
      .filter(usable)
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  if (schema !== null && (header === null || schema >= header)) return { updated: schema, from: 'schema' };
  return header === null ? { updated: null, from: null } : { updated: header, from: 'header' };
}
