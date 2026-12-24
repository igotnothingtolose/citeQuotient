import { resolveTxt } from 'node:dns/promises';

/*
 * Whether a mailbox can tell that email from our sending domain is ours (step 13 section 4.9,
 * "Deliverability"): the three records it looks up, looked up here the same way. The Reports page shows
 * what was found, and "not checked" when nobody answered (SP-35).
 */

export const DOMAIN_RECORDS = ['SPF', 'DKIM', 'DMARC'] as const;
export type DomainRecord = (typeof DOMAIN_RECORDS)[number];
/** Whether each record is there; null when that could not be found out. */
export type DomainRecords = Readonly<Record<DomainRecord, boolean | null>>;

const NOT_CHECKED: DomainRecords = { SPF: null, DKIM: null, DMARC: null };

type LookUp = (name: string) => Promise<string[][]>;

/** A page does not wait longer than this for the domain's name servers. */
const WITHIN_MS = 1_500;
/** Records rarely change; one that is missing is looked for again sooner. */
const KEEP_FOUND_MS = 60 * 60_000;
const KEEP_OTHER_MS = 5 * 60_000;

/** The text records of a name: none when it has none, null when nobody could say. */
async function records(name: string, lookUp: LookUp): Promise<string[] | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('late')), WITHIN_MS);
  });
  try {
    // A long record comes in pieces.
    return (await Promise.race([lookUp(name), late])).map((pieces) => pieces.join(''));
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null;
  } finally {
    clearTimeout(timer);
  }
}

const holds = (found: string[] | null, start: RegExp): boolean | null =>
  found === null ? null : found.some((record) => start.test(record.trim()));

/** A domain without a DMARC record of its own goes by the one of the domain above it. */
async function hasDmarc(domain: string, lookUp: LookUp): Promise<boolean | null> {
  const labels = domain.split('.');
  for (let at = 0; at <= labels.length - 2; at += 1) {
    const found = holds(await records(`_dmarc.${labels.slice(at).join('.')}`, lookUp), /^v=DMARC1\b/i);
    if (found !== false) return found;
  }
  return false;
}

/** Looks a sending domain's records up, at the names Resend gives them by default. */
export async function lookUpDomain(domain: string, lookUp: LookUp = resolveTxt): Promise<DomainRecords> {
  if (!domain.includes('.')) return NOT_CHECKED;
  const [SPF, DKIM, DMARC] = await Promise.all([
    records(`send.${domain}`, lookUp).then((found) => holds(found, /^v=spf1\b/i)),
    // A key that was taken back has an empty `p`.
    records(`resend._domainkey.${domain}`, lookUp).then((found) => holds(found, /(^|;)\s*p=[^\s;]/i)),
    hasDmarc(domain, lookUp),
  ]);
  return { SPF, DKIM, DMARC };
}

const kept = new Map<string, { readonly until: number; readonly found: Promise<DomainRecords> }>();

/** The records of the domain an address is at, remembered for a while. */
export async function domainRecords(
  address: string,
  now = Date.now(),
  lookUp: LookUp = resolveTxt,
): Promise<DomainRecords> {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase();
  const before = kept.get(domain);
  if (before && before.until > now) return before.found;
  const found = lookUpDomain(domain, lookUp);
  kept.set(domain, { until: now + KEEP_OTHER_MS, found });
  const all = await found;
  if (DOMAIN_RECORDS.every((record) => all[record])) kept.set(domain, { until: now + KEEP_FOUND_MS, found });
  return all;
}
