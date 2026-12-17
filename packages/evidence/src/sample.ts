import type { StoredBrand, StoredCitation } from '@cq/core';
import type { EvidenceRecord, RunInput } from './card';

/*
 * F3's sample card (step 09 section 5), fictional, as a UI fixture: "best CRM for small business in
 * India" · ChatGPT · run 2 of 3 · 7 December 2026, 10:42 IST · gpt-6 · India · English, with its
 * brands, sources, descriptions and three fan-out queries, extracted the way step 05 stores it.
 *
 * Section 5 also lists the cited-but-not-named flag, but it names Corvana (4th), and step 05 sets
 * that flag only when the client's page is cited and the client is not named (its own sample-card
 * test has the flag false). So run 2 shows "Corvana is named and its own page is cited", and the
 * flag's wording shows on run 1, where Corvana's page is cited and Corvana is not named. With run 3
 * showing no sources, the runs compare as section 4.1's example: "Corvana named in 2 of 3 runs;
 * sources overlap 40%" (decision S09-06).
 */

export const SAMPLE_IDS = {
  workspace: '6f1c2a3b-0000-4000-8000-000000000001',
  project: '7a2b3c4d-0000-4000-8000-000000000002',
  prompt: '9b000000-0000-4000-8000-000000000001',
  check: 'c0000000-0000-4000-8000-000000000001',
  corvana: 'b0000000-0000-4000-8000-000000000001',
  pipeloop: 'b0000000-0000-4000-8000-000000000002',
  briskly: 'b0000000-0000-4000-8000-000000000003',
  salesmint: 'b0000000-0000-4000-8000-000000000004',
  runs: [
    'a0000000-0000-4000-8000-000000000001',
    'a0000000-0000-4000-8000-000000000002',
    'a0000000-0000-4000-8000-000000000003',
  ],
} as const;

export const SAMPLE_PROMPT = 'best CRM for small business in India';

export const SAMPLE_MARKDOWN = `For a small business in India, the right CRM depends on team size, budget and how much of your selling happens on WhatsApp. These are the options that come up most often:

1. **PipeLoop**: the popular pick for growing sales teams, with a simple pipeline, good automation and native WhatsApp integration. Paid plans step up quickly as you add users.
2. **Briskly**: best when budget is tight. Its generous free plan covers up to three users, and setup takes an afternoon.
3. **Salesmint**: built with Indian billing in mind, offering GST-ready invoicing and Tally exports, which suits trading and service businesses.
4. **Corvana**: an affordable option for small teams that mainly need contact management and WhatsApp follow-ups. Reporting is more basic than the others.
5. **Ledgerly**: a newer tool that combines a light CRM with invoicing.

If most of your leads arrive on WhatsApp, shortlist two of these and run both on a two-week trial before you commit.`;

const RUN_1 = `For a small team in India, **PipeLoop** is the popular pick, and **Briskly** has a generous free plan. Both connect to WhatsApp.`;

const RUN_3 = `**Corvana** suits small teams that sell on WhatsApp. **PipeLoop** has the simpler pipeline.`;

type Kind = StoredBrand['role'];

/** A brand as step 05 stores it: its mentions found in the answer's own text. */
function brand(
  markdown: string,
  position: number,
  name: string,
  role: Kind,
  brandId: string | null,
  sentiment: StoredBrand['sentiment'],
  phrases: string[],
): StoredBrand {
  const start = markdown.indexOf(name);
  if (start < 0) throw new Error(`${name} is not in the answer`);
  return {
    position,
    brand_id: brandId,
    name,
    role,
    first_offset: start,
    mention_count: 1,
    spans: [{ alias: name, start, end: start + name.length }],
    sentiment,
    phrases,
    found_by: brandId === null ? 'llm' : 'both',
  };
}

function website(
  position: number,
  url: string,
  title: string,
  cls: StoredCitation['class'],
  brandId: string | null = null,
): StoredCitation {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return {
    position,
    kind: 'website',
    title,
    url,
    source_url: null,
    host,
    site: host,
    class: cls,
    brand_id: brandId,
    subtype: null,
    by:
      cls === 'own'
        ? 'own_domain'
        : cls === 'rival'
          ? 'rival_domain'
          : cls === 'community'
            ? 'community_list'
            : 'default',
    review_brand_ids: null,
  };
}

const { corvana, pipeloop, briskly, salesmint } = SAMPLE_IDS;

export const SAMPLE_BRANDS: readonly StoredBrand[] = [
  brand(SAMPLE_MARKDOWN, 1, 'PipeLoop', 'rival', pipeloop, 'positive', ['popular pick', 'simple pipeline']),
  brand(SAMPLE_MARKDOWN, 2, 'Briskly', 'rival', briskly, 'positive', ['generous free plan']),
  brand(SAMPLE_MARKDOWN, 3, 'Salesmint', 'rival', salesmint, 'neutral', ['GST-ready invoicing']),
  brand(SAMPLE_MARKDOWN, 4, 'Corvana', 'client', corvana, 'neutral', ['affordable option for small teams']),
  brand(SAMPLE_MARKDOWN, 5, 'Ledgerly', 'unknown', null, 'neutral', []),
];

export const SAMPLE_CITATIONS: readonly StoredCitation[] = [
  website(1, 'https://bestcrmguide.in/top-crm-india', 'Top 10 CRM tools for Indian SMEs', 'third_party'),
  website(2, 'https://pipeloop.com/pricing', 'Pricing | PipeLoop', 'rival', pipeloop),
  website(
    3,
    'https://www.reddit.com/r/IndianStartups/comments/1abcde/best_crm_for_a_small_team/',
    'Best CRM for a small team? : r/IndianStartups',
    'community',
  ),
  website(4, 'https://corvana.com/features/whatsapp', 'WhatsApp follow-ups | Corvana', 'own', corvana),
  {
    position: 5,
    kind: 'business_profile',
    title: 'Briskly Technologies',
    url: null,
    source_url: null,
    host: null,
    site: null,
    class: 'rival',
    brand_id: briskly,
    subtype: null,
    by: 'profile',
    review_brand_ids: null,
  },
];

export const SAMPLE_FANOUT = [
  'best CRM software India 2026',
  'CRM with WhatsApp integration small business',
  'affordable CRM for Indian startups',
];

/** Run 2, the sample card itself. */
export const SAMPLE_RECORD: EvidenceRecord = {
  link: {
    id: SAMPLE_IDS.runs[1],
    workspace_id: SAMPLE_IDS.workspace,
    project_id: SAMPLE_IDS.project,
    prompt_version_id: SAMPLE_IDS.prompt,
    check_id: SAMPLE_IDS.check,
    audit_id: null,
    engine: 'chatgpt',
    run_index: 2,
    answer_id: 'd0000000-0000-4000-8000-000000000002',
    answered_at: '2026-12-07T05:14:00Z',
  },
  prompt: {
    id: SAMPLE_IDS.prompt,
    text: SAMPLE_PROMPT,
    intent: 'discovery',
    language: 'en',
    country: 'IN',
    schedule: 'weekly',
    is_branded: false,
  },
  check: {
    id: SAMPLE_IDS.check,
    scheduled_for: '2026-12-07T05:00:00Z',
    status: 'complete',
    is_branded: false,
  },
  project: { id: SAMPLE_IDS.project, name: 'Corvana', market: 'IN' },
  client: { id: corvana, name: 'Corvana' },
  answer: {
    status: 'ok',
    model_label: 'gpt-6',
    // 10:42 in India (IST, UTC+5:30).
    captured_at: '2026-12-07T05:12:00Z',
    markdown: SAMPLE_MARKDOWN,
    fanout_queries: SAMPLE_FANOUT,
  },
  extraction: {
    status: 'complete',
    brands: SAMPLE_BRANDS,
    new_brands: [
      { name: 'Ledgerly', first_offset: SAMPLE_MARKDOWN.indexOf('Ledgerly'), seen_by: ['chatgpt', 'llm'] },
    ],
    citations: SAMPLE_CITATIONS,
    no_sources: false,
    cited_not_named: false,
    named_not_cited: false,
    extracted_at: '2026-12-07T05:20:00Z',
  },
};

const RUN_1_BRANDS = [
  brand(RUN_1, 1, 'PipeLoop', 'rival', pipeloop, 'positive', ['popular pick']),
  brand(RUN_1, 2, 'Briskly', 'rival', briskly, 'positive', ['generous free plan']),
];
const RUN_1_CITATIONS = [
  website(1, 'https://corvana.com/features/whatsapp', 'WhatsApp follow-ups | Corvana', 'own', corvana),
  website(2, 'https://pipeloop.com/pricing', 'Pricing | PipeLoop', 'rival', pipeloop),
];
const RUN_3_BRANDS = [
  brand(RUN_3, 1, 'Corvana', 'client', corvana, 'positive', []),
  brand(RUN_3, 2, 'PipeLoop', 'rival', pipeloop, 'neutral', ['simpler pipeline']),
];

/** Run 1: Corvana's page is cited, but the answer never names Corvana. */
export const SAMPLE_RUN_1: EvidenceRecord = {
  ...SAMPLE_RECORD,
  link: { ...SAMPLE_RECORD.link, id: SAMPLE_IDS.runs[0], run_index: 1 },
  answer: { ...SAMPLE_RECORD.answer!, captured_at: '2026-12-07T05:11:00Z', markdown: RUN_1 },
  extraction: {
    ...SAMPLE_RECORD.extraction!,
    brands: RUN_1_BRANDS,
    new_brands: [],
    citations: RUN_1_CITATIONS,
    cited_not_named: true,
  },
};

/** The prompt's three runs on ChatGPT, as `answers_behind` lists them for the comparison. */
export const SAMPLE_RUNS: readonly RunInput[] = [
  {
    linkId: SAMPLE_IDS.runs[0],
    label: 'Run 1',
    run: 1,
    status: 'ok',
    modelLabel: 'gpt-6',
    extractionStatus: 'complete',
    brands: RUN_1_BRANDS,
    citations: RUN_1_CITATIONS,
  },
  {
    linkId: SAMPLE_IDS.runs[1],
    label: 'Run 2',
    run: 2,
    status: 'ok',
    modelLabel: 'gpt-6',
    extractionStatus: 'complete',
    brands: SAMPLE_BRANDS,
    citations: SAMPLE_CITATIONS,
  },
  {
    linkId: SAMPLE_IDS.runs[2],
    label: 'Run 3',
    run: 3,
    status: 'ok',
    modelLabel: 'gpt-6',
    extractionStatus: 'complete',
    brands: RUN_3_BRANDS,
    citations: [],
  },
];
