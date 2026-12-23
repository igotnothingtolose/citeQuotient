import {
  CRAWLER_STATUS_LABELS,
  countsTowardReach,
  crawlerOf,
  type CrawlerAccess,
  type CrawlerToken,
} from '@cq/audit/crawlers';
import { METRIC_STATE_LABELS, formatCount } from '@cq/core';
import {
  FINDING,
  pathOf,
  type FactConflict,
  type SchemaFinding,
  type SchemaType,
  type SiteFindings,
  type SitePageRole,
} from '@cq/source-gaps/stored';
import { dayWords, reasonWords } from '@cq/source-gaps/words';
import { fixPill, type FixPill } from './gaps';
import { shortUrl, type FixOfSource } from './reads';

/*
 * The monthly check of the client's own site in words (step 12 section 4.4; F5-07, F5-08): what the
 * worker found and stored, and the fix each finding has in the list. Whatever nobody could see reads
 * "Not checked", and a page without a date is "Unknown", never old (SP-35, F5-14).
 */

export interface Mark {
  readonly text: string;
  readonly pill: 'p-up' | 'p-down' | 'p-flat' | 'p-dash';
  readonly icon: 'check' | 'warn' | 'info';
}

const ok = (text: string): Mark => ({ text, pill: 'p-up', icon: 'check' });
const bad = (text: string): Mark => ({ text, pill: 'p-down', icon: 'warn' });
const info = (text: string): Mark => ({ text, pill: 'p-flat', icon: 'info' });
const none = (text: string): Mark => ({ text, pill: 'p-dash', icon: 'info' });
const NOT_CHECKED = none(METRIC_STATE_LABELS.not_checked);

export interface CheckItem {
  readonly name: string;
  readonly mark: Mark;
  /** What was found, each with the fix it has in the list, if any. */
  readonly found: readonly { readonly text: string; readonly fix: FixPill | null }[];
}

export interface SchemaLine {
  readonly type: SchemaType;
  readonly mark: Mark;
  readonly where: string;
  readonly fix: FixPill | null;
}

export interface FreshnessLine {
  readonly path: string;
  readonly url: string;
  readonly updated: string;
  readonly mark: Mark;
  readonly fix: FixPill | null;
}

export interface CrawlerLine {
  readonly token: string;
  readonly purpose: string;
  /** Decides nothing that the engines we track can show. */
  readonly information: boolean;
  readonly mark: Mark;
  readonly note: string;
}

export interface SiteCheckView {
  readonly items: readonly CheckItem[];
  readonly schema: readonly SchemaLine[];
  readonly freshness: readonly FreshnessLine[];
  readonly crawlers: readonly CrawlerLine[];
  readonly crawlersFix: FixPill | null;
  /** The key pages nobody could read, with why, and those the site does not seem to have. */
  readonly unread: readonly { readonly address: string; readonly why: string }[];
  readonly absent: string | null;
}

/** "PipeLoop, Briskly or Salesmint". */
const either = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}`;

const ROLE_NAMES: Readonly<Record<SitePageRole, string>> = {
  home: 'home page',
  about: 'About page',
  pricing: 'pricing page',
  services: 'services page',
  contact: 'contact page',
  comparison: 'comparison page',
  faq: 'FAQ',
  cited: 'cited page',
};

export function siteCheckView(
  findings: SiteFindings,
  {
    brand,
    rivals,
    fixes,
  }: {
    readonly brand: string;
    readonly rivals: readonly string[];
    readonly fixes: readonly FixOfSource[];
  },
): SiteCheckView {
  const fixOf = (finding: string): FixPill | null => fixPill(fixes.filter((fix) => fix.finding === finding));
  const { domain, comparison, faq, facts, llmsTxt, pages } = findings;
  /** Why nobody can say whether there is such a page: its address could not be read, or no page could. */
  const unread = (role: 'comparison' | 'faq'): string => {
    const address = pages.some((page) => page.state === 'read')
      ? pages.find((page) => page.role === role && page.state === 'not_checked')
      : undefined;
    return address
      ? `${shortUrl(address.url)} could not be read, so nobody knows.`
      : `No page of ${domain} could be read, so nobody knows.`;
  };

  const comparisonItem: CheckItem = {
    name: 'Comparison page',
    ...(comparison.state === 'present'
      ? {
          mark: ok('Present'),
          found: [
            { text: `${shortUrl(comparison.url ?? domain)} compares ${brand} with others.`, fix: null },
          ],
        }
      : comparison.state === 'missing'
        ? {
            mark: bad('Missing'),
            found: [
              {
                text: `No page compares ${brand} with ${rivals.length > 0 ? either(rivals) : 'its rivals'}. Buyers ask engines to compare, and they cite pages that do.`,
                fix: fixOf(FINDING.comparison),
              },
            ],
          }
        : { mark: NOT_CHECKED, found: [{ text: unread('comparison'), fix: null }] }),
  };

  const faqItem: CheckItem = {
    name: 'FAQ',
    ...(faq.state === 'present'
      ? {
          mark: ok('Present'),
          found: [
            {
              text: `${shortUrl(faq.url ?? domain)} answers common questions${faq.markup === 'missing' ? ', and no FAQPage markup says so yet' : ''}.`,
              fix: faq.markup === 'missing' ? fixOf(FINDING.schema('FAQPage')) : null,
            },
          ],
        }
      : faq.state === 'missing'
        ? {
            mark: bad('Missing'),
            found: [
              {
                text: `No page on ${domain} answers common questions as questions and answers.`,
                fix: fixOf(FINDING.faq),
              },
            ],
          }
        : { mark: NOT_CHECKED, found: [{ text: unread('faq'), fix: null }] }),
  };

  return {
    items: [comparisonItem, faqItem, factsItem(facts, brand, fixOf), llmsItem(llmsTxt)],
    schema: findings.schema.map((entry) => schemaLine(entry, findings, fixOf)),
    freshness: findings.freshness.map(({ url, updated, state }) => ({
      path: pathOf(url),
      url,
      updated: updated === null ? 'Unknown' : dayWords(updated),
      mark: state === 'stale' ? bad('Refresh this page') : state === 'fresh' ? ok('Fresh') : none('No date'),
      fix: state === 'stale' ? fixOf(FINDING.refresh(url)) : null,
    })),
    crawlers: findings.crawlers.map(crawlerLine),
    crawlersFix: fixOf(FINDING.crawlers),
    unread: pages
      .filter((page) => page.state === 'not_checked')
      .map((page) => ({ address: shortUrl(page.url), why: reasonWords(page.reason, brand) })),
    absent:
      either(pages.filter((page) => page.state === 'missing').map((page) => ROLE_NAMES[page.role])) || null,
  };
}

const conflictWords = ({ url, says, sheet }: FactConflict): string =>
  `${shortUrl(url)} says ${says}; your facts sheet says ${sheet}.`;

function factsItem(
  facts: SiteFindings['facts'],
  brand: string,
  fixOf: (finding: string) => FixPill | null,
): CheckItem {
  const name = 'Facts against your facts sheet';
  switch (facts.state) {
    case 'agree':
      return {
        name,
        mark: ok('No contradictions'),
        found: [
          {
            text: `${facts.pages === 1 ? 'The page' : `The ${formatCount(facts.pages)} pages`} compared say nothing else than your facts sheet.`,
            fix: null,
          },
        ],
      };
    case 'conflict':
      return {
        name,
        mark: bad(
          facts.conflicts.length === 1
            ? '1 contradiction'
            : `${formatCount(facts.conflicts.length)} contradictions`,
        ),
        found: facts.conflicts.map((conflict) => ({
          text: conflictWords(conflict),
          fix: fixOf(FINDING.fact(conflict)),
        })),
      };
    case 'no_facts':
      return {
        name,
        mark: none('No facts yet'),
        found: [
          {
            text: `Nobody has confirmed a fact about ${brand}, so there is nothing to compare with.`,
            fix: null,
          },
        ],
      };
    case 'not_checked':
      return {
        name,
        mark: NOT_CHECKED,
        found: [{ text: 'The pages could not be compared with your facts sheet this time.', fix: null }],
      };
  }
}

const LLMS_NOTE = 'Noted for information only. No engine we track reads it to decide what to show.';

function llmsItem(state: SiteFindings['llmsTxt']): CheckItem {
  const mark = state === 'present' ? info('Found') : state === 'absent' ? info('Not found') : NOT_CHECKED;
  return { name: 'llms.txt', mark, found: [{ text: LLMS_NOTE, fix: null }] };
}

function schemaLine(
  { type, state, url }: SchemaFinding,
  { schema }: SiteFindings,
  fixOf: (finding: string) => FixPill | null,
): SchemaLine {
  const path = url === null ? '' : pathOf(url);
  switch (state) {
    case 'present':
      return { type, mark: ok('Present'), where: path === '/' ? 'Home page' : path, fix: null };
    case 'missing':
      return {
        type,
        mark: bad('Missing'),
        where: 'On none of the pages checked',
        fix: fixOf(FINDING.schema(type)),
      };
    case 'not_needed': {
      const other: SchemaType = type === 'Product' ? 'SoftwareApplication' : 'Product';
      const covered = schema.some((each) => each.type === other && each.state === 'present');
      return {
        type,
        mark: none('Not needed'),
        where: covered ? `${other} covers it` : `${other} fits what is sold here`,
        fix: null,
      };
    }
    case 'optional':
      return {
        type,
        mark: info('Optional'),
        where:
          type === 'LocalBusiness' ? 'For places customers visit' : 'For a product or an app with a price',
        fix: null,
      };
    case 'not_checked':
      return { type, mark: NOT_CHECKED, where: 'No page’s markup could be read', fix: null };
  }
}

/** What a block means, where the table alone would mislead. */
const BLOCK_NOTES: Partial<Readonly<Record<CrawlerToken, string>>> = {
  'OAI-SearchBot': 'The site is left out of ChatGPT search answers',
  GPTBot: 'Training only; no effect on ChatGPT search',
  Googlebot: 'The site is left out of Google Search, AI Overviews and AI Mode',
  'Google-Extended': 'Keeps pages out of Gemini, not out of AI Overviews or AI Mode',
};

function crawlerLine({ token, status, blockedPaths }: CrawlerAccess): CrawlerLine {
  const crawler = crawlerOf(token);
  const label = CRAWLER_STATUS_LABELS[status];
  return {
    token,
    purpose: crawler?.purpose ?? '',
    information: crawler === undefined || !countsTowardReach(crawler),
    mark:
      status === 'allowed'
        ? ok(label)
        : status === 'blocked' || status === 'partly'
          ? bad(label)
          : none(label),
    note:
      status === 'blocked'
        ? (BLOCK_NOTES[token] ?? '')
        : status === 'partly'
          ? `May not read ${blockedPaths.join(', ')}`
          : '',
  };
}

/** The day the next check is due: the 1st of the next month, UTC (S12-26). */
export const nextSiteCheck = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
