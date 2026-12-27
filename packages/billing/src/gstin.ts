/**
 * Indian GST registration numbers (F8-09, F8-17). A GSTIN is 15 characters: the state's code, the
 * holder's PAN, a number, a Z and a check character worked out from the other 14, so most typing mistakes
 * are found here. Whether a registration is still active only the GST portal knows (gap G9).
 */

/** The states and territories by their GST code, as an invoice names the place of supply. */
export const GST_STATES: Readonly<Record<string, string>> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

export const isGstState = (code: string): boolean => Object.hasOwn(GST_STATES, code);

export const stateName = (code: string): string => GST_STATES[code] ?? code;

/** What a founder found on the GST portal; `unchecked` until one has looked (gap G9). */
export const GSTIN_STATUSES = ['unchecked', 'active', 'inactive'] as const;
export type GstinStatus = (typeof GSTIN_STATUSES)[number];

const SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARACTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The last character of a GSTIN, from its first 14. */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (const [index, character] of [...first14].entries()) {
    const product = CHARACTERS.indexOf(character) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARACTERS.charAt((36 - (sum % 36)) % 36);
}

export type GstinCheck =
  | { readonly ok: true; readonly gstin: string; readonly stateCode: string }
  /** `format`: not the 15 characters; `state`: no such state; `check`: a character is mistyped. */
  | { readonly ok: false; readonly reason: 'format' | 'state' | 'check' };

/** Reads a GSTIN as people type it: in small letters, or with spaces. */
export function checkGstin(typed: string): GstinCheck {
  const gstin = typed.replace(/[\s-]/g, '').toUpperCase();
  if (!SHAPE.test(gstin)) return { ok: false, reason: 'format' };
  const stateCode = gstin.slice(0, 2);
  if (!isGstState(stateCode)) return { ok: false, reason: 'state' };
  if (gstinCheckCharacter(gstin.slice(0, 14)) !== gstin.at(-1)) return { ok: false, reason: 'check' };
  return { ok: true, gstin, stateCode };
}

type Reason = Extract<GstinCheck, { ok: false }>['reason'];

/** What is wrong with a GSTIN. */
export const gstinFault = (reason: Reason): string =>
  reason === 'format'
    ? 'Doesn’t match the 15-character GSTIN format.'
    : reason === 'state'
      ? 'Its first two digits are no state’s code.'
      : 'One of its characters is mistyped: they don’t fit together.';

/** What is wrong with a customer's, and what that means, for the billing details form. */
export const gstinProblem = (reason: Reason): string =>
  `${gstinFault(reason)} Without a valid GSTIN, invoices are issued business-to-consumer.`;
