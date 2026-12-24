import { MemoryRawStore, clientReportPdfObjectKey } from '@cq/adapters/storage';
import { reportLinkPath } from '@cq/core';
import { clientReportBranding } from '@cq/reports';
import { SAMPLE_BRANDING, SAMPLE_MONTHLY, SAMPLE_WEEKLY } from '@cq/reports/sample';
import { PRODUCT } from '@cq/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sentOn, sharedReportPdf } from '../../lib/reports/shared';
import type { AgencyCard, SharedReport } from '../../lib/supabase/database';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

/*
 * A client report behind its link (step 13; F6-04, F6-10 to F6-12, F6-15), as the server renders it from
 * `shared_report`. The database's side (the token, who may see a draft, when a link stops) is tested in
 * packages/db, the report's own pages in packages/reports, and the printed PDF in apps/renderer.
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
}));

const route = await import('../../app/(shared)/r/[agency]/[token]/page');
const { POST } = await import('../../app/(shared)/r/[agency]/[token]/view/route');

type LiveReport = SharedReport & { state: 'live' };

// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-client-report-token'.padEnd(43, '0');
const PATH = 'northlight-digital';
const ours = clientReportBranding({
  whiteLabel: false,
  workspaceName: 'Corvana',
  branding: null,
  ownerEmail: 'asha@corvana.example',
  product: { name: PRODUCT.name, url: 'https://app.example.com' },
});

const live = (over: Partial<LiveReport> = {}): LiveReport => ({
  state: 'live',
  path: PATH,
  draft: false,
  send_on: '2026-12-01',
  // Seven in the morning in India, two hours before it is emailed.
  released_at: '2026-12-01T01:30:00Z',
  report: SAMPLE_MONTHLY,
  branding: SAMPLE_BRANDING,
  comments: {},
  pdf: 'none',
  ...over,
});

const AGENCY: AgencyCard = {
  name: 'Northlight',
  white_label: true,
  branding: {
    display_name: 'Northlight Digital',
    accent: '#3a49b8',
    logo: null,
    footer: null,
    cta_label: 'Book a call',
    cta_url: 'https://northlight.example/call',
  },
  contact: 'hello@northlight.example',
};

const params = (token = TOKEN, agency = PATH) => ({
  params: Promise.resolve({ agency, token }),
  searchParams: Promise.resolve({}),
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

let db: FakeDb;
const answers = (shared: SharedReport | null) => db.onRpc('shared_report', { data: shared, error: null });
const render = async (token?: string, agency?: string) =>
  renderToStaticMarkup(await route.default(params(token, agency)));

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  answers(live());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('the report a client opens', () => {
  it('shows the agency’s bar and the four pages, with no sign-in and nothing of ours', async () => {
    const html = await render();
    expect(db.rpcCalls).toEqual([{ name: 'shared_report', args: { p_token: TOKEN } }]);
    const page = text(html);
    expect(page).toContain('Northlight Digital · Corvana CRM · November 2026 report Book a call');
    expect(page).toContain('Share of voice rose from 11% to 14% in November');
    expect(page).toContain('sent 1 December 2026');
    expect(html).toContain('<header class="pubbar report-bar" style="--p-acc:#3a49b8">');
    expect(html.match(/data-sheet/g)).toHaveLength(4);
    // What the PDF service looks for.
    expect(html).toContain('data-printable');
    expect(html.toLowerCase()).not.toContain(PRODUCT.name.toLowerCase());
    expect(html).not.toMatch(/\/w\/|\/sign-in|<script|<iframe|<form/);
    expect(page).not.toContain('Draft');
  });

  it('opens the answers it cites under its own link', async () => {
    const [answer] = SAMPLE_MONTHLY.evidence;
    expect(await render()).toContain(`href="/e/${TOKEN}/${answer}"`);
  });

  it('shows the agency’s comments beside the numbers (section 4.9)', async () => {
    answers(live({ comments: { share_of_voice: 'Our listing went live on the 14th.' } }));
    expect(text(await render())).toContain('Our listing went live on the 14th.');
  });

  it('shows a weekly summary as one screen, which is no PDF', async () => {
    answers(live({ report: SAMPLE_WEEKLY, send_on: '2026-11-30', released_at: '2026-11-30T01:30:00Z' }));
    const html = await render();
    expect(text(html)).toContain('Weekly summary · week of 23 Nov');
    expect(html.match(/data-sheet/g)).toHaveLength(1);
    expect(html).not.toContain('data-printable');
  });

  it('carries our name on our own plans, and no button that leads nowhere', async () => {
    answers(live({ branding: ours }));
    const html = await render();
    expect(text(html)).toContain(`${PRODUCT.name} · Corvana CRM · November 2026 report`);
    expect(html).not.toContain('btn sm cta');
  });

  it('says so while it is a draft that its workspace looks over', async () => {
    answers(live({ draft: true, released_at: null }));
    const page = text(await render());
    expect(page).toContain('Draft: only your workspace can open it');
    expect(page).not.toContain(' sent ');
  });

  it('offers the PDF once it is printed, and only where this server can read it', async () => {
    const offered = async () => text(await render()).includes('Download PDF');
    vi.stubEnv('NODE_ENV', 'development');
    for (const state of ['none', 'pending', 'failed'] as const) {
      answers(live({ pdf: state }));
      expect(await offered(), state).toBe(false);
    }
    answers(live({ pdf: 'ready' }));
    expect(await offered()).toBe(true);
    expect(await render()).toContain(`<a class="btn sm" href="/r/${PATH}/${TOKEN}/pdf">`);
    vi.stubEnv('NODE_ENV', 'production');
    expect(await offered()).toBe(false);
  });

  it('is titled without our name, never indexed, and sends no referrer', async () => {
    expect(await route.generateMetadata(params())).toEqual({
      title: { absolute: 'November 2026 report · Corvana CRM' },
      referrer: 'no-referrer',
      robots: { index: false, follow: false, nocache: true },
    });
    answers(null);
    expect((await route.generateMetadata(params())).title).toEqual({ absolute: 'AI visibility report' });
  });
});

describe('the day it says it was sent', () => {
  it('is its schedule’s, or the day it was let out when that came later, as its market counts days', () => {
    expect(sentOn(live())).toBe('1 December 2026');
    // Already the 1st in India when it was let out.
    expect(sentOn(live({ released_at: '2026-11-30T20:05:00Z' }))).toBe('1 December 2026');
    expect(sentOn(live({ released_at: '2026-12-03T06:00:00Z' }))).toBe('3 December 2026');
    // A report somebody asked for has no day of its own.
    const asked = { send_on: null, released_at: '2026-12-01T01:30:00Z' };
    expect(sentOn(live(asked))).toBe('1 December 2026');
    expect(sentOn(live({ ...asked, report: { ...SAMPLE_MONTHLY, market: 'US' } }))).toBe('30 November 2026');
    expect(sentOn(live({ draft: true }))).toBeNull();
    expect(sentOn(live({ released_at: null }))).toBeNull();
  });
});

describe('a link that shows no report', () => {
  it('says so in the agency’s name, with the agency’s address and never ours (F6-12)', async () => {
    answers({ state: 'stopped', path: PATH, agency: AGENCY });
    const html = await render();
    expect(text(html)).toContain(
      'Northlight Digital This link no longer works This report is no longer shared here. ' +
        'Ask Northlight Digital at hello@northlight.example for a new link.',
    );
    expect(html).toContain('href="mailto:hello@northlight.example"');
    expect(html.toLowerCase()).not.toContain(PRODUCT.name.toLowerCase());
    expect(html).not.toContain('Corvana');
  });

  it('names the workspace on our own plans, which have no agency', async () => {
    answers({
      state: 'stopped',
      path: 'corvana',
      agency: { name: 'Corvana', white_label: false, branding: null, contact: 'asha@corvana.example' },
    });
    expect(text(await render(TOKEN, 'corvana'))).toContain(
      `${PRODUCT.name} This link no longer works This report is no longer shared here. ` +
        'Ask Corvana at asha@corvana.example for a new link.',
    );
  });

  it('leads to its own address when the agency’s part of it was changed', async () => {
    await expect(render(TOKEN, 'another-agency')).rejects.toThrow(`redirect:/r/${PATH}/${TOKEN}`);
    answers({ state: 'stopped', path: PATH, agency: AGENCY });
    await expect(render(TOKEN, 'another-agency')).rejects.toThrow(`redirect:/r/${PATH}/${TOKEN}`);
  });

  it('is “not found” for a link nobody issued, and never looks up a malformed one', async () => {
    answers(null);
    await expect(render()).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);
    for (const token of [TOKEN.slice(1), `${TOKEN}=`, '../../w'])
      await expect(render(token)).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);
  });

  it('never hides a database error as “not found”', async () => {
    db.onRpc('shared_report', { data: null, error: { message: 'connection lost' } });
    await expect(render()).rejects.toThrow('Could not read the shared report');
  });
});

describe('the report as a PDF (F6-10)', () => {
  const PDF = new TextEncoder().encode('%PDF-1.4 four pages');
  const get = async (store?: Parameters<typeof sharedReportPdf>[3]) => {
    const stored = new MemoryRawStore();
    await stored.putFile(clientReportPdfObjectKey(TOKEN), PDF, 'application/pdf');
    return sharedReportPdf(db.client, PATH, TOKEN, store === undefined ? stored : store);
  };

  it('is saved under the client’s name by whoever holds the link', async () => {
    answers(live({ pdf: 'ready' }));
    const response = await get();
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="AI visibility report.pdf"; ' +
        "filename*=UTF-8''Corvana%20CRM%20-%20November%202026%20report.pdf",
    );
    // Only the link was read: saving the PDF is not another opening of the report.
    expect(db.rpcCalls).toEqual([{ name: 'shared_report', args: { p_token: TOKEN } }]);
  });

  it('leads back to the report’s page when there is none to give, which says why', async () => {
    for (const shared of [
      live({ pdf: 'pending' }),
      live({ pdf: 'failed' }),
      { state: 'stopped', path: PATH, agency: AGENCY } as const,
      null,
    ]) {
      answers(shared);
      const response = await get();
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(reportLinkPath(PATH, TOKEN));
    }
  });

  it('asks for another try when our storage fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers(live({ pdf: 'ready' }));
    expect((await get(new MemoryRawStore())).status).toBe(503);
    expect((await get(null)).status).toBe(503);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });
});

describe('counting its views (F6-11)', () => {
  const post = (token: string) =>
    POST(new Request(`http://localhost${reportLinkPath(PATH, token)}/view`, { method: 'POST' }), {
      params: Promise.resolve({ agency: PATH, token }),
    });

  it('passes the token on, and answers the same whatever came of it', async () => {
    expect((await post(TOKEN)).status).toBe(204);
    expect(db.rpcCalls).toEqual([{ name: 'count_link_view', args: { p_token: TOKEN } }]);
    expect((await post('not-a-token')).status).toBe(204);
    expect(db.rpcCalls).toHaveLength(1);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.onRpc('count_link_view', { data: null, error: { code: '57014', message: `timed out on ${TOKEN}` } });
    expect((await post(TOKEN)).status).toBe(204);
    // The log names the error, never the link.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });
});
