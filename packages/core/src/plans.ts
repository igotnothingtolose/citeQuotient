/**
 * Plans and their limits (step 07 sections 4.3 and 4.4; F8-08, F8-20). The plans themselves are
 * rows of the `plans` table, so prices and limits change without code (R-23, FD-02); this module
 * holds only their vocabulary and the words the screens use about them.
 */

/**
 * What kind of plan a row is: free (the Free audit plan), paid (a monthly price), custom (Agency
 * Scale, a manual deal), trial (14 days, no card) or pilot (the founders' 30-day pilots, D10).
 */
export const PLAN_KINDS = ['free', 'paid', 'custom', 'trial', 'pilot'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];

/** Who a plan is for: agency workspaces, brand workspaces, or either. */
export const PLAN_AUDIENCES = ['agency', 'brand', 'any'] as const;
export type PlanAudience = (typeof PLAN_AUDIENCES)[number];

/** The plans a workspace is on for nothing: one each per email domain or address (section 4.5). */
export const FREE_PLAN_KINDS: readonly PlanKind[] = ['free', 'trial'];

/** Plans that end on a date: the trial and the pilot. */
export const TIMED_PLAN_KINDS: readonly PlanKind[] = ['trial', 'pilot'];

/** A plan as the `plans` table holds it. Prices are monthly, in minor units, before GST. */
export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly kind: PlanKind;
  readonly audience: PlanAudience;
  readonly sort: number;
  /** Listed on /pricing. */
  readonly isPublic: boolean;
  /** A person may choose it without the founders (paid plans still need payment, step 15). */
  readonly selfServe: boolean;
  readonly priceInrMinor: number | null;
  readonly priceUsdMinor: number | null;
  /** Not defined yet (gap G3): null until the founders set GBP prices. */
  readonly priceGbpMinor: number | null;
  readonly limits: PlanLimits;
  readonly tracking: boolean;
  readonly whiteLabel: boolean;
  /** How long a trial or pilot lasts; null for plans that renew. */
  readonly days: number | null;
  readonly blurb: string;
  readonly features: readonly string[];
}

/**
 * The limits that apply to a workspace. Null means "not limited": Agency Scale's custom limits
 * until the founders set them for the deal.
 */
export interface PlanLimits {
  readonly projects: number | null;
  readonly prompts: number | null;
  readonly dailyPrompts: number | null;
  /** Audits a month; for a trial or pilot, over its whole length. */
  readonly audits: number | null;
}

/** The limits a person can reach, as the database names them in its refusals. */
export const LIMIT_KINDS = ['projects', 'prompts', 'daily_prompts', 'audits'] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

/** How many are left under a limit; null when nothing limits it. Never below zero. */
export function remaining(limit: number | null, used: number): number | null {
  return limit === null ? null : Math.max(0, limit - used);
}

/** Whether one more would pass the limit. */
export function atLimit(limit: number | null, used: number): boolean {
  return limit !== null && used >= limit;
}

const NOUNS: Readonly<Record<LimitKind, readonly [one: string, many: string]>> = {
  projects: ['project', 'projects'],
  prompts: ['prompt', 'prompts'],
  daily_prompts: ['daily prompt', 'daily prompts'],
  audits: ['audit', 'audits'],
};

/** "1 project", "5 client projects", "300 prompts": the agency's projects are its clients. */
export function countOf(kind: LimitKind, n: number, agency = false): string {
  const [one, many] = NOUNS[kind];
  const noun = n === 1 ? one : many;
  return `${n.toLocaleString('en-IN')} ${kind === 'projects' && agency ? `client ${noun}` : noun}`;
}

/**
 * The upgrade prompt at a limit (section 4.4), in the prototype's words: what the plan includes, and
 * that tracking of what exists keeps running (F8-08).
 */
export function limitPrompt(
  kind: LimitKind,
  limit: number,
  planName: string,
  agency = false,
): { readonly title: string; readonly body: string } {
  const what = countOf(kind, limit, agency);
  const body =
    limit === 0
      ? `${planName} does not include ${NOUNS[kind][1]}. Upgrade to add them; tracking for your current projects keeps running either way.`
      : `${planName} includes ${what}. Upgrade to add more; tracking for your current projects keeps running either way.`;
  return { title: limit === 0 ? `${planName} has no ${NOUNS[kind][1]}` : `You’ve reached ${what}`, body };
}

/**
 * The database's refusal at a limit names it in the hint (`limit_projects`, `limit_audits`, ...),
 * with the numbers as JSON in the detail. Null for any other refusal.
 */
export function limitOfHint(hint: string | null | undefined): LimitKind | null {
  const kind = hint?.startsWith('limit_') ? hint.slice('limit_'.length) : '';
  return (LIMIT_KINDS as readonly string[]).includes(kind) ? (kind as LimitKind) : null;
}

/**
 * "2 audits left this month", "1 audit left in your trial", "No audits left in your pilot": a trial's
 * or pilot's audits last its whole length, other plans' a month.
 */
export function auditsLeft(left: number, kind: PlanKind): string {
  const period = kind === 'trial' ? 'in your trial' : kind === 'pilot' ? 'in your pilot' : 'this month';
  if (left === 0) return `No audits left ${period}`;
  return `${left.toLocaleString('en-IN')} ${left === 1 ? 'audit' : 'audits'} left ${period}`;
}

const DAY_MS = 86_400_000;

/** A plan's period as a person counts it: "day 14 of 31". The end is the first moment of the next one. */
export function periodDay(
  period: { readonly start: string; readonly end: string },
  now: Date,
): { readonly day: number; readonly days: number } {
  const start = Date.parse(period.start);
  const days = Math.max(1, Math.round((Date.parse(period.end) - start) / DAY_MS));
  return { day: Math.min(days, Math.max(1, Math.floor((now.getTime() - start) / DAY_MS) + 1)), days };
}

/** What a count comes to by the end of the period at the pace so far (F8-07): used × days ÷ day. */
export function atThisPace(
  used: number,
  period: { readonly start: string; readonly end: string },
  now: Date,
): number {
  const { day, days } = periodDay(period, now);
  return (used * days) / day;
}

/**
 * The day an allowance runs out at the pace so far, before rounding (F8-07): day × limit ÷ used. It can
 * lie past the period's end.
 */
export function runOutDay(
  limit: number,
  used: number,
  period: { readonly start: string; readonly end: string },
  now: Date,
): number {
  return (periodDay(period, now).day * limit) / used;
}

/**
 * When an allowance runs out at the pace so far: the day of the period and its date. Null when it
 * lasts the period, when nothing has been used or everything has, and when nothing limits it.
 */
export function runsOutOn(
  limit: number | null,
  used: number,
  period: { readonly start: string; readonly end: string },
  now: Date,
): { readonly day: number; readonly date: Date } | null {
  if (limit === null || used === 0 || used >= limit) return null;
  const day = Math.round(runOutDay(limit, used, period, now));
  if (day > periodDay(period, now).days) return null;
  return { day, date: new Date(Date.parse(period.start) + (day - 1) * DAY_MS) };
}

/** The share of an allowance from which the meters warn (F8-08): 80%. */
export const LIMIT_WARN_SHARE = 0.8;

/** Whole days from `now` until `endsAt`, rounded up; 0 once it has passed. */
export function daysLeft(endsAt: string | Date, now: Date): number {
  const end = typeof endsAt === 'string' ? Date.parse(endsAt) : endsAt.getTime();
  return Math.max(0, Math.ceil((end - now.getTime()) / DAY_MS));
}

/** Whether a trial or pilot has ended. Plans that renew never end here (payments are step 15). */
export function planEnded(endsAt: string | null, now: Date): boolean {
  return endsAt !== null && Date.parse(endsAt) <= now.getTime();
}

/** A price from minor units: "₹9,999" or "$119"; "Free" at zero; "Custom" when there is none. */
export function formatPlanPrice(minor: number | null, currency: 'INR' | 'USD' | 'GBP'): string {
  if (minor === null) return 'Custom';
  if (minor === 0) return 'Free';
  const units = minor / 100;
  const whole = Number.isInteger(units);
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : currency === 'GBP' ? 'en-GB' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(units);
}
