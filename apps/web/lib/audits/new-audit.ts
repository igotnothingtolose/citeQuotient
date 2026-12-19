import { AUDIT_MAX_RIVALS, type Language, type Market } from '@cq/core';
import type { SetupAnswer, SiteCheckView } from '../workspaces/setup';
import {
  POLL_MS,
  fileRequest,
  freshFiled,
  siteOf,
  statusOf,
  waitingIds,
  type Filed,
  type RequestStatus,
} from '../workspaces/wizard';

/*
 * The new-audit form's logic (step 10 section 4.1; F1-01), apart from React so it can be tested.
 */

/** The prototype's three steps: who to audit, its questions, and the run. */
export const AUDIT_STAGES = ['Prospect', 'Questions', 'Run'] as const;

/** A domain of the form, from what was typed to the worker's answer. */
export interface SiteCheck {
  readonly input: string;
  readonly filed: Filed;
  readonly status: RequestStatus;
  readonly site: SiteCheckView | null;
}

/** A site that can be audited: it loads, whatever else the check had to say about it. */
export const isAccepted = (check: SiteCheck): check is SiteCheck & { readonly site: SiteCheckView } =>
  check.status === 'done' && check.site !== null && check.site.verdict !== 'blocked';

/** What a check needs of the page around it. */
export interface SiteCheckDeps {
  readonly file: (site: string) => Promise<{ readonly id?: string; readonly error?: string }>;
  readonly read: (ids: readonly string[]) => Promise<{ readonly answers?: readonly SetupAnswer[] }>;
  readonly wait: (ms: number) => Promise<void>;
  /** False once the person has left the page. */
  readonly live: () => boolean;
}

/**
 * Files a domain's check and asks for the answer every two seconds until there is one, or until the
 * wizards' give-up time, when it counts as not checked (SP-35). `show` gets every change. Null when
 * the page was left meanwhile.
 */
export async function checkSite(
  input: string,
  deps: SiteCheckDeps,
  show: (check: SiteCheck) => void,
): Promise<SiteCheck | null> {
  const answers: Record<string, SetupAnswer> = {};
  let filed = freshFiled();
  const now = (): SiteCheck => ({
    input,
    filed,
    status: statusOf(filed, answers, Date.now()),
    site: siteOf(filed, answers),
  });
  await fileRequest(
    () => deps.file(input),
    (next) => {
      filed = next;
      if (deps.live()) show(now());
    },
    () => undefined,
  );
  for (;;) {
    if (!deps.live()) return null;
    const check = now();
    show(check);
    const waiting = waitingIds([filed], answers, Date.now());
    if (waiting.length === 0) return check;
    await deps.wait(POLL_MS);
    try {
      for (const answer of (await deps.read(waiting)).answers ?? []) answers[answer.id] = answer;
    } catch {
      // The connection dropped: asked again in two seconds.
    }
  }
}

/** The same domain typed twice is checked once. */
export const siteKey = (typed: string): string =>
  typed
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '');

/** "Tarango Travels" from tarango-travels.in, until the site's own title says better. */
export function brandGuess(domain: string): string {
  const [label = ''] = siteKey(domain).split(/[/.]/);
  return label
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** The market a new audit starts on: the workspace's own country where we measure it. */
export const marketFor = (country: string): Market =>
  country === 'US' ? 'US' : country === 'GB' ? 'UK' : 'IN';

/** The form as it opens: empty, or an earlier audit's details. */
export interface NewAuditValues {
  readonly domain: string;
  /** The prospect's other domains. */
  readonly others: readonly string[];
  readonly brandName: string;
  readonly category: string;
  readonly market: Market;
  readonly language: Language;
  readonly rivals: readonly string[];
  /** Draft the questions and wait for them to be checked, instead of running them at once (F1-02). */
  readonly editFirst: boolean;
}

/** The rivals' fields: three to start with, as the prototype shows, and never more than five. */
export const rivalFields = (rivals: readonly string[]): string[] =>
  [...rivals.slice(0, AUDIT_MAX_RIVALS), '', '', ''].slice(
    0,
    Math.max(3, Math.min(rivals.length, AUDIT_MAX_RIVALS)),
  );

export interface FormErrors {
  readonly domain?: string;
  readonly brandName?: string;
  readonly category?: string;
}

/** What is missing before anything is checked. */
export function formErrors(values: {
  readonly domain: string;
  readonly brandName: string;
  readonly category: string;
}): FormErrors {
  const site = siteKey(values.domain);
  return {
    ...(/^[^\s/]+\.[^\s/.]+/u.test(site) ? {} : { domain: 'Enter a domain like example.com.' }),
    ...(values.brandName.trim() === '' ? { brandName: 'Enter the brand’s name.' } : {}),
    ...(values.category.trim() === ''
      ? { category: 'Say what the brand sells, such as “CRM software”.' }
      : {}),
  };
}

/** The domains to check, as typed, each once: the prospect's, then the others it goes by. */
export function sitesToCheck(domain: string, others: readonly string[]): string[] {
  const seen = new Set<string>();
  return [domain, ...others].filter((typed) => {
    const key = siteKey(typed);
    if (key === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
