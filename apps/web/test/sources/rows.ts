import { AI_CRAWLERS } from '@cq/audit/crawlers';
import type { SiteFindings } from '@cq/source-gaps/stored';
import type {
  CitedSiteRow,
  FixRow,
  FixTargetRow,
  PromptRow,
  SiteCheckRow,
  SourcePageRow,
  SourceRequestRow,
  SourceSnapshotRow,
} from '../../lib/supabase/database';

/*
 * Step 12 section 5's fixture as the worker stores it: Corvana's gaps, cited sites, own pages and fixes
 * for the 30 days to 5 December 2026. `pnpm seed:spec` builds the answers these counts come from.
 */

export const W = '6f1c2a3b-0000-4000-8000-000000000001';
export const P = '7a2b3c4d-0000-4000-8000-000000000002';
export const BASE = `/w/${W}/projects/${P}`;
export const NOW = new Date('2026-12-05T10:00:00Z');
export const CORVANA = '0c0c0c0c-0000-4000-8000-000000000001';
export const PIPELOOP = '0c0c0c0c-0000-4000-8000-000000000002';
export const BRISKLY = '0c0c0c0c-0000-4000-8000-000000000003';
export const SALESMINT = '0c0c0c0c-0000-4000-8000-000000000004';

const id = (kind: string, index: number): string =>
  `${kind}000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
export const promptId = (index: number): string => id('9b', index);
export const pageId = (index: number): string => id('c0', index);
export const fixId = (index: number): string => id('f0', index);
const promptIds = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => promptId(index + 1));

export const named = (...names: string[]) =>
  names.map((name) => ({
    id: { PipeLoop: PIPELOOP, Briskly: BRISKLY, Salesmint: SALESMINT }[name] ?? null,
    name,
  }));

export const snapshot = (extra: Partial<SourceSnapshotRow> = {}): SourceSnapshotRow => ({
  project_id: P,
  workspace_id: W,
  window_from: '2026-11-06',
  window_to: '2026-12-06',
  answers: 576,
  previous_answers: 576,
  basis: {
    runs: 3,
    n_valid: 576,
    n_requested: 580,
    coverage: 576 / 580,
    model_labels: [
      { engine: 'chatgpt', label: 'gpt-6' },
      { engine: 'gemini', label: 'gemini-3-pro' },
      { engine: 'ai_overview', label: null },
    ],
    llm_failed: 0,
    llm_unavailable: 0,
    pending: 0,
  },
  other_brands: ['Ledgerly'],
  computed_at: '2026-12-05T06:00:00Z',
  ...extra,
});

export const sourcePage = (index: number, extra: Partial<SourcePageRow> = {}): SourcePageRow => ({
  id: pageId(index),
  workspace_id: W,
  project_id: P,
  page_key: `https://site${index}.in/page`,
  url: `https://site${index}.in/page`,
  title: `Page ${index}`,
  host: `site${index}.in`,
  site: `site${index}.in`,
  class: 'third_party',
  subtype: null,
  answers: 3,
  previous_answers: null,
  change_verdict: null,
  score: 3,
  prompt_ids: promptIds(1),
  engines: ['chatgpt'],
  link_ids: [],
  verdict: 'rivals_not_you',
  decided_by: 'search',
  reason: null,
  page_kind: 'page',
  named: named('PipeLoop'),
  snippet: 'PipeLoop is the pick.',
  payment_note: null,
  checked_at: '2026-12-01T05:00:00Z',
  recheck_at: '2026-12-31T05:00:00Z',
  brands_key: 'k',
  gap_since: '2026-11-10T05:00:00Z',
  resolved_at: null,
  names_us_at: null,
  names_us_by: null,
  ...extra,
});

/** The three gaps of section 5, in no order. */
export const REDDIT = sourcePage(3, {
  url: 'https://www.reddit.com/r/smallbusiness/comments/which_crm_small_sales_team/',
  title: 'Which CRM do you use for a small sales team? : r/smallbusiness',
  site: 'reddit.com',
  class: 'community',
  answers: 5,
  prompt_ids: promptIds(3),
  engines: ['chatgpt', 'gemini'],
  score: 8,
  named: named('PipeLoop', 'Briskly'),
  snippet: 'We moved from spreadsheets to PipeLoop and never looked back.',
});
export const LISTICLE = sourcePage(1, {
  url: 'https://bestcrmguide.in/top-crm-india',
  title: 'Top 10 CRM tools for Indian SMEs | Best CRM Guide',
  site: 'bestcrmguide.in',
  answers: 9,
  prompt_ids: promptIds(6),
  engines: ['chatgpt', 'gemini', 'ai_mode'],
  score: 17,
  named: named('PipeLoop', 'Briskly', 'Salesmint', 'Ledgerly'),
  snippet: '1. PipeLoop 2. Briskly 3. Salesmint 4. Ledgerly',
  payment_note: 'Featured listings are paid placements.',
});
export const ALTERNATIVES = sourcePage(2, {
  url: 'https://saasreviewhub.com/pipeloop-alternatives',
  title: 'PipeLoop alternatives',
  site: 'saasreviewhub.com',
  subtype: 'review_site',
  answers: 6,
  prompt_ids: promptIds(4),
  engines: ['chatgpt', 'gemini'],
  score: 10,
  named: named('Briskly', 'Salesmint'),
  snippet: 'Briskly and Salesmint are the closest picks.',
});

/** The three with what makes 48 checked pages of which 11 name the client, one unread and one in doubt. */
export const PAGES: SourcePageRow[] = [
  REDDIT,
  LISTICLE,
  ALTERNATIVES,
  ...Array.from({ length: 11 }, (_, index) =>
    sourcePage(100 + index, { verdict: 'names_you', snippet: null, named: [], gap_since: null }),
  ),
  ...Array.from({ length: 34 }, (_, index) =>
    sourcePage(200 + index, { verdict: 'no_rivals', snippet: null, named: [], gap_since: null }),
  ),
  sourcePage(4, {
    url: 'https://crmcompare.co/salesmint-review',
    title: 'Salesmint review: pros and cons',
    site: 'crmcompare.co',
    subtype: 'review_site',
    answers: 3,
    prompt_ids: promptIds(2),
    engines: ['chatgpt', 'gemini'],
    score: 9,
    verdict: 'not_checked',
    decided_by: null,
    reason: 'blocked',
    named: [],
    snippet: null,
    page_kind: null,
    gap_since: null,
  }),
  sourcePage(5, {
    title: 'CRM pricing compared',
    score: 4,
    verdict: 'not_sure',
    decided_by: 'model',
    reason: 'comparison_table',
    gap_since: null,
  }),
];

export const site = (name: string, answers: number, naming: number, extra: Partial<CitedSiteRow> = {}) => ({
  project_id: P,
  workspace_id: W,
  site: name,
  kind: 'website' as const,
  class: 'third_party' as const,
  subtype: null,
  brand_id: null,
  review_brand_ids: [],
  answers,
  naming,
  prompt_ids: promptIds(4),
  engines: ['chatgpt', 'gemini'] as CitedSiteRow['engines'],
  link_ids: [],
  ...extra,
});

/** Section 5's four sites, one under three answers, the client's own, a rival's, and two profiles. */
export const SITES: CitedSiteRow[] = [
  site('startupstack.in', 21, 21),
  site('saasreviewhub.com', 58, 0, { subtype: 'review_site' }),
  site('crmratings.in', 36, 17, { subtype: 'review_site' }),
  site('reddit.com', 47, 0, { class: 'community' }),
  site('techledger.news', 2, 1, { subtype: 'news' }),
  site('corvana.com', 90, 88, { class: 'own', brand_id: CORVANA }),
  site('pipeloop.com', 40, 3, { class: 'rival', brand_id: PIPELOOP }),
  site('profile:corvana services pune', 4, 1, {
    kind: 'business_profile',
    review_brand_ids: [CORVANA, PIPELOOP],
  }),
  site('profile:sharma traders', 5, 0, { kind: 'business_profile' }),
];

const ownPage = (index: number, path: string, answers: number, engines: number, change: number) =>
  sourcePage(index, {
    url: `https://corvana.com${path}`,
    title: null,
    site: 'corvana.com',
    class: 'own',
    answers,
    previous_answers: answers - change,
    change_verdict: 'within_normal_swing',
    engines: (['chatgpt', 'gemini', 'ai_overview', 'ai_mode'] as const).slice(0, engines),
    prompt_ids: promptIds(6),
    verdict: null,
    decided_by: null,
    named: [],
    snippet: null,
    page_kind: null,
    checked_at: null,
    recheck_at: null,
    gap_since: null,
  });

/** Section 5's own pages, in no order. */
export const OWN_PAGES: SourcePageRow[] = [
  ownPage(11, '/pricing', 41, 3, 9),
  ownPage(12, '/features/whatsapp', 64, 4, 22),
  ownPage(13, '/blog/crm-for-real-estate', 6, 1, -3),
];

export const fix = (index: number, extra: Partial<FixRow> = {}): FixRow => ({
  id: fixId(index),
  workspace_id: W,
  project_id: P,
  type: 'get_listed',
  title: `Fix ${index}`,
  page_url: null,
  source_page_id: null,
  finding: null,
  finding_note: null,
  priority: 'normal',
  status: 'todo',
  owner_role: null,
  owner_id: null,
  due_on: null,
  notes: '',
  created_by: 'u1',
  created_at: '2026-11-20T09:00:00Z',
  brief: null,
  brief_at: null,
  done_at: null,
  won_at: null,
  won_by: null,
  won_note: null,
  evidence: null,
  evidence_at: null,
  won_supported: false,
  dismissed_weeks: null,
  ...extra,
});

/** Section 5's fix list, in no order: what each asks for, who does it, where it stands and by when. */
export const FIXES: FixRow[] = [
  fix(3, {
    type: 'add_schema',
    title: 'Add FAQ schema to the pricing page',
    page_url: 'https://corvana.com/pricing',
    finding: 'schema:FAQPage',
    finding_note: 'corvana.com/pricing answers questions, but no page marks them up as an FAQ.',
    status: 'done',
    owner_role: 'Agency developer',
    due_on: '2026-11-10',
    done_at: '2026-11-10T09:00:00Z',
    created_by: null,
    evidence: {
      before: { mentions: 22, runs: 144, weeks: 4 },
      after: { mentions: 18, runs: 72, weeks: 2 },
      delta: 0.097,
      z: null,
      z_eff: null,
      deff: 2.2,
      verdict: 'too_early_to_tell',
      left_out: 0,
    },
  }),
  fix(4, {
    type: 'update_fact',
    title: 'Correct the old ₹499 price on the About page',
    page_url: 'https://corvana.com/about',
    status: 'won',
    owner_role: 'Client',
    due_on: '2026-10-20',
    done_at: '2026-10-19T09:00:00Z',
    won_at: '2026-11-24T09:00:00Z',
    won_note: 'The page shows ₹799 now, and no answer has repeated the old price since.',
  }),
  fix(2, {
    type: 'comparison_page',
    title: 'Publish a Corvana vs PipeLoop comparison page',
    page_url: 'https://corvana.com/compare/pipeloop',
    owner_role: 'Client marketing',
    due_on: '2027-01-10',
  }),
  fix(1, {
    title: 'Get listed on “PipeLoop alternatives”',
    page_url: ALTERNATIVES.url,
    source_page_id: ALTERNATIVES.id,
    status: 'in_progress',
    owner_role: 'Agency content lead',
    due_on: '2026-12-20',
  }),
];

/** Section 5's before and after: 17 of 288 runs, then 49 of 288. */
export const REAL_RISE = {
  before: { mentions: 17, runs: 288, weeks: 4 },
  after: { mentions: 49, runs: 288, weeks: 4 },
  delta: 49 / 288 - 17 / 288,
  z: 4.19,
  z_eff: 2.82,
  deff: 2.2,
  verdict: 'real_change',
  left_out: 0,
} as const;

/** The first questions as a fix's targets. */
export const targetsOfFix = (
  index: number,
  count: number,
  engines: FixTargetRow['engines'] = null,
): FixTargetRow[] =>
  promptIds(count).map((prompt_id) => ({
    fix_id: fixId(index),
    prompt_id,
    project_id: P,
    workspace_id: W,
    engines,
  }));

export const TARGETS: FixTargetRow[] = [
  ...targetsOfFix(1, 4),
  ...targetsOfFix(2, 4),
  ...targetsOfFix(3, 3),
  ...targetsOfFix(4, 2),
];

export const request = (extra: Partial<SourceRequestRow> = {}): SourceRequestRow => ({
  id: id('d0', 1),
  workspace_id: W,
  project_id: P,
  kind: 'page_check',
  page_id: null,
  fix_id: null,
  fresh: true,
  state: 'pending',
  requested_by: 'u1',
  attempts: 0,
  created_at: '2026-12-05T09:59:00Z',
  started_at: null,
  finished_at: null,
  failure: null,
  ...extra,
});

export const prompt = (index: number, extra: Partial<PromptRow> = {}): PromptRow => ({
  id: promptId(index),
  workspace_id: W,
  project_id: P,
  text: `best CRM software for team ${index}`,
  intent: 'discovery',
  language: 'en',
  country: 'IN',
  schedule: 'weekly',
  priority_rank: null,
  status: 'active',
  is_branded: false,
  version: 1,
  supersedes_id: null,
  superseded_at: null,
  created_at: `2026-11-01T00:00:${String(index).padStart(2, '0')}Z`,
  ...extra,
});

export const FINDINGS: SiteFindings = {
  version: 1,
  domain: 'corvana.com',
  pages: [
    { role: 'home', url: 'https://corvana.com/', state: 'read', reason: null },
    { role: 'pricing', url: 'https://corvana.com/pricing', state: 'read', reason: null },
    { role: 'about', url: 'https://corvana.com/about', state: 'not_checked', reason: 'timeout' },
    { role: 'comparison', url: 'https://corvana.com/compare', state: 'missing', reason: null },
    { role: 'contact', url: 'https://corvana.com/contact', state: 'missing', reason: null },
  ],
  comparison: { state: 'missing', url: null },
  faq: { state: 'present', url: 'https://corvana.com/pricing', markup: 'missing' },
  schema: [
    { type: 'Organization', state: 'present', url: 'https://corvana.com/' },
    { type: 'SoftwareApplication', state: 'present', url: 'https://corvana.com/features' },
    { type: 'Product', state: 'not_needed', url: null },
    { type: 'FAQPage', state: 'missing', url: null },
    { type: 'LocalBusiness', state: 'optional', url: null },
  ],
  facts: {
    state: 'conflict',
    pages: 4,
    conflicts: [
      {
        field: 'price',
        sheet: 'Starter ₹799 a month',
        says: '₹499 a month',
        quote: 'Plans start at ₹499 a month.',
        url: 'https://corvana.com/about',
      },
    ],
  },
  crawlers: AI_CRAWLERS.map(({ token }) => ({
    token,
    status: token === 'GPTBot' ? 'blocked' : token === 'Googlebot' ? 'partly' : 'allowed',
    blockedPaths: token === 'Googlebot' ? ['/pricing'] : [],
  })),
  llmsTxt: 'absent',
  freshness: [
    {
      url: 'https://corvana.com/blog/crm-for-real-estate',
      updated: '2025-11-01',
      from: 'header',
      state: 'stale',
    },
    { url: 'https://corvana.com/pricing', updated: '2026-11-10', from: 'schema', state: 'fresh' },
    { url: 'https://corvana.com/integrations', updated: null, from: null, state: 'unknown' },
  ],
  open: ['comparison', 'schema:FAQPage', 'refresh:/blog/crm-for-real-estate'],
};

export const siteCheck = (extra: Partial<SiteCheckRow> = {}): SiteCheckRow => ({
  id: id('e0', 1),
  workspace_id: W,
  project_id: P,
  checked_at: '2026-12-01T03:00:00Z',
  pages: 10,
  findings: FINDINGS,
  ...extra,
});
