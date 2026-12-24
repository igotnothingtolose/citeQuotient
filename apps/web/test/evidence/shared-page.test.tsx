import { SAMPLE_IDS, SAMPLE_RECORD } from '@cq/evidence/sample';
import { SAMPLE_BRANDING } from '@cq/reports/sample';
import { PRODUCT } from '@cq/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isClientLinkToken, sharedEvidencePath } from '../../lib/evidence/shared';
import type { AgencyCard, SharedEvidence } from '../../lib/supabase/database';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

/*
 * The read-only evidence route (step 09 section 4.4; F3-10): one answer under a client link,
 * opened without an account, in the agency's name only (F6-15), as the server renders it from
 * `shared_evidence`. The database's side (the token, its states, the workspace boundary) is tested
 * in packages/db and the RLS suite.
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const route = await import('../../app/(shared)/e/[token]/[linkId]/page');
const Shared = route.default;

// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-client-link-token'.padEnd(43, '0');
const RUN_2 = SAMPLE_IDS.runs[1];
const AGENCY: AgencyCard = {
  name: 'Northlight',
  white_label: true,
  branding: {
    display_name: 'Northlight Digital',
    accent: '#3a49b8',
    logo: null,
    footer: null,
    cta_label: null,
    cta_url: null,
  },
  contact: 'hello@northlight.example',
};

const params = (token: string, linkId: string) => ({
  params: Promise.resolve({ token, linkId }),
  searchParams: Promise.resolve({}),
});

/** The page's words, a space between elements. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

let db: FakeDb;
function answers(shared: SharedEvidence | null) {
  db.onRpc('shared_evidence', { data: shared, error: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  answers({ state: 'answer', agency: AGENCY, branding: SAMPLE_BRANDING, card: SAMPLE_RECORD });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('The shared evidence page fetched something');
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a client link’s token', () => {
  it('is 32 random bytes in base64url, nothing else', () => {
    expect(isClientLinkToken(TOKEN)).toBe(true);
    for (const value of [
      TOKEN.slice(1),
      `${TOKEN}x`,
      `${TOKEN.slice(1)}=`,
      `${TOKEN.slice(1)}/`,
      '',
      null,
      7,
    ])
      expect(isClientLinkToken(value)).toBe(false);
    expect(sharedEvidencePath(TOKEN, RUN_2)).toBe(`/e/${TOKEN}/${RUN_2}`);
  });
});

describe('the read-only evidence route (section 4.4)', () => {
  it('shows one answer read-only, in the agency’s name and never ours', async () => {
    const html = renderToStaticMarkup(await Shared(params(TOKEN, RUN_2)));
    expect(db.rpcCalls).toEqual([{ name: 'shared_evidence', args: { p_token: TOKEN, p_link_id: RUN_2 } }]);
    const page = text(html);
    expect(page).toContain('Northlight Digital Corvana · AI answer evidence');
    expect(page).toContain('Evidence “best CRM for small business in India”');
    expect(page).toContain('ChatGPT · run 2 of 3 · 7 December 2026, 05:12 UTC · gpt-6 · India · English');
    expect(html).toContain('<span class="bm c" title="Corvana · client">Corvana</span>');
    expect(page).toContain('Sources (5)');
    expect(page).toContain('Searches ChatGPT ran behind this answer');
    expect(page).toContain('Questions? Contact Northlight Digital at hello@northlight.example');
    // In the colour frozen with the report that cites it, in the bar and in the page's own links and marks.
    expect(html.match(/style="--p-acc:#3a49b8"/g)).toHaveLength(2);
    // Nothing else of the workspace: no other run, no relabelling, no way into the app.
    for (const absent of ['Relabel', 'Copy permalink', 'Compare runs', 'Run 1', '/w/', '/setup'])
      expect(html).not.toContain(absent);
    expect(html).not.toContain(PRODUCT.name);
    // Rendered from the stored copy: nothing loads from outside, and every source opens safely.
    expect(html).not.toMatch(/<(img|script|iframe|form|style|object|embed)\b/i);
    expect(fetch).not.toHaveBeenCalled();
    for (const anchor of html.match(/<a [^>]*href="http[^"]*"[^>]*>/g) ?? [])
      expect(anchor).toContain('rel="nofollow noopener noreferrer"');
  });

  it('is titled in the agency’s name, never indexed, and sends no referrer', async () => {
    const metadata = await route.generateMetadata(params(TOKEN, RUN_2));
    expect(metadata).toEqual({
      title: { absolute: 'Evidence · Northlight Digital' },
      referrer: 'no-referrer',
      robots: { index: false, follow: false, nocache: true },
    });
    answers(null);
    expect((await route.generateMetadata(params(TOKEN, RUN_2))).title).toEqual({ absolute: 'Evidence' });
  });

  it('says a link has stopped, or that an answer is not on it, in the agency’s name', async () => {
    answers({ state: 'stopped', agency: AGENCY });
    const stopped = text(renderToStaticMarkup(await Shared(params(TOKEN, RUN_2))));
    expect(stopped).toContain('Northlight Digital This link no longer works');
    expect(stopped).toContain(
      'This answer is no longer shared here. Ask Northlight Digital at hello@northlight.example for a new link.',
    );
    expect(stopped).not.toContain('best CRM');

    answers({ state: 'missing', agency: AGENCY });
    const missing = text(renderToStaticMarkup(await Shared(params(TOKEN, RUN_2))));
    expect(missing).toContain('This answer is not on this link');
    expect(missing).toContain(
      'ask Northlight Digital at hello@northlight.example for the link to this answer',
    );
  });

  it('is “not found” for a link nobody issued, and never asks about a malformed address', async () => {
    answers(null);
    await expect(Shared(params(TOKEN, RUN_2))).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);

    for (const [token, linkId] of [
      [TOKEN.slice(1), RUN_2],
      [`${TOKEN}=`, RUN_2],
      [TOKEN, 'not-a-link'],
    ] as const)
      await expect(Shared(params(token, linkId))).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);
  });

  it('shows a branded prompt’s badge, and what a run returned instead of an answer', async () => {
    answers({
      state: 'answer',
      agency: AGENCY,
      branding: SAMPLE_BRANDING,
      card: {
        ...SAMPLE_RECORD,
        // Branded as the check ran (the prompt may have changed since).
        check: { ...SAMPLE_RECORD.check!, is_branded: true },
        answer: { ...SAMPLE_RECORD.answer!, status: 'no_answer', markdown: '' },
        extraction: null,
      },
    });
    const page = text(renderToStaticMarkup(await Shared(params(TOKEN, RUN_2))));
    expect(page).toContain('Branded prompt · Evidence');
    expect(page).toContain('The engine returned no answer for this run. It is left out of every percentage.');
  });
});
