import { MemoryRawStore, auditPdfObjectKey } from '@cq/adapters/storage';
import { reportBranding } from '@cq/audit';
import { corvanaReport } from '@cq/audit/sample';
import { auditLinkPath } from '@cq/core';
import { PRODUCT } from '@cq/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pdfDisposition, sharedPdfResponse } from '../../lib/audits/pdf';
import { countWhenSeen, isReportToken, type ReportBrowser } from '../../lib/audits/shared';
import type { SharedAudit } from '../../lib/supabase/database';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

/*
 * The report's public link (step 10 section 4.5; F1-13, F1-14), as the server renders it from
 * `shared_audit`. The database's side (the token, 90 days, who is counted) is tested in packages/db;
 * the report's own pages in packages/audit.
 */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
}));

const route = await import('../../app/(shared)/a/[token]/page');
const { POST } = await import('../../app/(shared)/a/[token]/view/route');

// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-audit-report-token'.padEnd(43, '0');
const product = { name: PRODUCT.name, url: 'https://app.example.com/sign-up' };
const agency = reportBranding({
  whiteLabel: true,
  workspaceName: 'Northlight',
  branding: {
    display_name: 'Northlight Digital',
    accent: '#3a49b8',
    logo: null,
    footer: 'Northlight Digital · Bengaluru',
    cta_label: 'Book a call',
    cta_url: 'https://northlight.example/call',
  },
  product,
});
const ours = reportBranding({ whiteLabel: false, workspaceName: 'Solo', branding: null, product });

const live = (branding = agency, pdf: (SharedAudit & { state: 'live' })['pdf'] = 'none'): SharedAudit => ({
  state: 'live',
  report: corvanaReport,
  branding,
  // Late in the evening UTC, the next day in India.
  published_at: '2026-09-07T20:05:00Z',
  expires_at: '2026-12-06T20:05:00Z',
  pdf,
});

const params = (token = TOKEN) => ({
  params: Promise.resolve({ token }),
  searchParams: Promise.resolve({}),
});

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

let db: FakeDb;
const answers = (shared: SharedAudit | null) => db.onRpc('shared_audit', { data: shared, error: null });
const render = async (token?: string) => renderToStaticMarkup(await route.default(params(token)));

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

describe('the report a prospect opens', () => {
  it('shows the agency’s bar and the six pages, with no sign-in and nothing of ours', async () => {
    const html = await render();
    expect(db.rpcCalls).toEqual([{ name: 'shared_audit', args: { p_token: TOKEN } }]);
    const page = text(html);
    // Dates in the market's own time zone.
    expect(page).toContain(
      'Northlight Digital · shared 8 September 2026 · link expires 7 December 2026 Book a call',
    );
    expect(page).toContain('AI recommends PipeLoop in 14 of 19 buyer questions.');
    expect(page).toContain('Page 6 of 6');
    expect(html).toContain('<header class="pubbar report-bar" style="--p-acc:#3a49b8">');
    expect(html).toContain(
      'href="https://northlight.example/call" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).not.toContain(PRODUCT.name);
    expect(html).not.toMatch(/\/w\/|\/sign-in|<script|<iframe|<form/);
  });

  it('carries our name and link on the Free plan', async () => {
    answers(live(ours));
    const html = await render();
    expect(text(html)).toContain(`${PRODUCT.name} · shared 8 September 2026`);
    expect(html).toContain('href="https://app.example.com/sign-up"');
  });

  it('shows no button for a call to action without a link', async () => {
    answers(live({ ...agency, cta: { ...agency.cta, url: null } }));
    expect(await render()).not.toContain('btn sm cta');
  });

  it('offers the PDF once it is printed, and only where this server can read it', async () => {
    const offered = async () => text(await render()).includes('Download PDF');
    vi.stubEnv('NODE_ENV', 'development');
    for (const state of ['none', 'pending', 'failed'] as const) {
      answers(live(agency, state));
      expect(await offered(), state).toBe(false);
    }
    answers(live(agency, 'ready'));
    expect(await offered()).toBe(true);
    expect(await render()).toContain(`<a class="btn sm" href="/a/${TOKEN}/pdf">`);
    // Deployed without a key to our storage, as screenshots are.
    vi.stubEnv('NODE_ENV', 'production');
    expect(await offered()).toBe(false);
  });

  it('is titled without our name, never indexed, and sends no referrer', async () => {
    expect(await route.generateMetadata(params())).toEqual({
      title: { absolute: 'AI visibility audit · Corvana CRM' },
      referrer: 'no-referrer',
      robots: { index: false, follow: false, nocache: true },
    });
    answers(null);
    expect((await route.generateMetadata(params())).title).toEqual({ absolute: 'AI visibility audit' });
  });
});

describe('a link that shows no report', () => {
  it('says when it ran out, and who can send a new one', async () => {
    answers({ state: 'expired', branding: agency, expired_at: '2026-12-06T04:17:00Z' });
    const page = text(await render());
    expect(page).toContain('Northlight Digital This link has expired');
    expect(page).toContain('The report was open until 6 Dec 2026. Ask Northlight Digital for a new link.');
    expect(page).not.toContain('Corvana');
  });

  it('says when it is no longer shared', async () => {
    answers({ state: 'stopped', branding: agency });
    expect(text(await render())).toContain('This link no longer works The report is no longer shared.');
    // On the Free plan the report was ours in name only: the sender is the one to ask.
    answers({ state: 'stopped', branding: ours });
    expect(text(await render())).toContain('Ask the person who sent it to you about it.');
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
    db.onRpc('shared_audit', { data: null, error: { message: 'connection lost' } });
    await expect(render()).rejects.toThrow('Could not read the shared report');
  });
});

describe('the report as a PDF', () => {
  const PDF = new TextEncoder().encode('%PDF-1.4 six pages');
  const stored = async () => {
    const store = new MemoryRawStore();
    await store.putFile(auditPdfObjectKey(TOKEN), PDF, 'application/pdf');
    return store;
  };
  const get = async (token = TOKEN, store: Parameters<typeof sharedPdfResponse>[2] | undefined = undefined) =>
    sharedPdfResponse(db.client, token, store === undefined ? await stored() : store);

  it('is saved under the prospect’s name by whoever holds the link, and kept by nobody on the way', async () => {
    answers(live(agency, 'ready'));
    const response = await get();
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
    expect(Object.fromEntries(response.headers)).toEqual({
      'content-type': 'application/pdf',
      'content-length': String(PDF.byteLength),
      'content-disposition':
        'attachment; filename="AI visibility audit.pdf"; ' +
        "filename*=UTF-8''AI%20visibility%20audit%20-%20Corvana%20CRM.pdf",
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    });
    // Only the link was read: saving the PDF is not another opening of the report.
    expect(db.rpcCalls).toEqual([{ name: 'shared_audit', args: { p_token: TOKEN } }]);
  });

  it('gives any name a file can have', () => {
    const name = (brand: string) => decodeURIComponent(pdfDisposition(brand).split("filename*=UTF-8''")[1]!);
    expect(name('छोटा "व्यापार" CRM')).toBe('AI visibility audit - छोटा व्यापार CRM.pdf');
    expect(name('A/B: C\\D?\r\nX-Header: 1')).toBe('AI visibility audit - A B C D X-Header 1.pdf');
    expect(pdfDisposition("Asha's (New)*")).toMatch(
      /UTF-8''AI%20visibility%20audit%20-%20Asha%27s%20%28New%29\.pdf$/,
    );
    expect(pdfDisposition('छोटा')).toMatch(/^[\x20-\x7e]+$/);
  });

  it('leads back to the report’s page when there is none to give, which says why', async () => {
    const closed: (SharedAudit | null)[] = [
      live(agency, 'pending'),
      live(agency, 'failed'),
      { state: 'expired', branding: agency, expired_at: '2026-12-06T04:17:00Z' },
      { state: 'stopped', branding: agency },
      null,
    ];
    for (const shared of closed) {
      answers(shared);
      const response = await get();
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe(`/a/${TOKEN}`);
    }
    db.rpcCalls.length = 0;
    expect((await get('../../w')).headers.get('location')).toBe('/a/..%2F..%2Fw');
    expect(db.rpcCalls).toEqual([]);
  });

  it('asks for another try when our storage fails, and the log does not repeat the link', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    answers(live(agency, 'ready'));
    const away = { getFile: () => Promise.reject(new Error('R2 answered HTTP 500')) };
    for (const store of [null, new MemoryRawStore(), away]) {
      const response = await get(TOKEN, store);
      expect(response.status).toBe(503);
      expect(await response.text()).toBe(
        'The PDF can’t be opened right now. Please try again in a few minutes.',
      );
    }
    expect(logged).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);

    db.onRpc('shared_audit', { data: null, error: { message: 'connection lost' } });
    await expect(get()).rejects.toThrow('Could not read the shared report');
  });
});

describe('counting views', () => {
  const PATH = auditLinkPath(TOKEN);

  /** A browser tab: its storage, whether the page is looked at, and what it sent. */
  function tab(visible = true, stored: Map<string, string> | null = new Map()) {
    const sent: string[] = [];
    const listeners = new Set<() => void>();
    const document = {
      visibilityState: visible ? 'visible' : 'hidden',
      addEventListener: (_: string, listener: unknown) => void listeners.add(listener as () => void),
      removeEventListener: (_: string, listener: unknown) => void listeners.delete(listener as () => void),
    };
    const browser: ReportBrowser = {
      document: document as ReportBrowser['document'],
      storage: () => {
        if (!stored) throw new Error('SecurityError');
        return {
          getItem: (key) => stored.get(key) ?? null,
          setItem: (key, value) => void stored.set(key, value),
        };
      },
      send: (url) => void sent.push(url),
    };
    const look = (at: DocumentVisibilityState) => {
      document.visibilityState = at;
      for (const listener of [...listeners]) listener();
    };
    return { browser, sent, listeners, look };
  }

  it('counts one opening a tab, however often the page loads in it', () => {
    const { browser, sent } = tab();
    countWhenSeen(PATH, browser);
    countWhenSeen(PATH, browser);
    expect(sent).toEqual([`/a/${TOKEN}/view`]);
  });

  it('waits until a page opened in the background is looked at', () => {
    const { browser, sent, listeners, look } = tab(false);
    countWhenSeen(PATH, browser);
    expect(sent).toEqual([]);
    look('visible');
    look('hidden');
    look('visible');
    expect(sent).toHaveLength(1);
    expect(listeners.size).toBe(0);

    const left = tab(false);
    countWhenSeen(PATH, left.browser)();
    left.look('visible');
    expect(left.sent).toEqual([]);
  });

  it('counts where the browser keeps nothing', () => {
    const { browser, sent, look } = tab(true, null);
    countWhenSeen(PATH, browser);
    look('hidden');
    look('visible');
    expect(sent).toHaveLength(1);
  });

  it('passes the token on, and answers the same whatever came of it', async () => {
    const post = (token: string) =>
      POST(new Request('http://localhost/a/x/view', { method: 'POST' }), {
        params: Promise.resolve({ token }),
      });
    expect((await post(TOKEN)).status).toBe(204);
    expect(db.rpcCalls).toEqual([{ name: 'count_audit_view', args: { p_token: TOKEN } }]);
    expect((await post('not-a-token')).status).toBe(204);
    expect(db.rpcCalls).toHaveLength(1);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.onRpc('count_audit_view', { data: null, error: { code: '57014', message: `timed out on ${TOKEN}` } });
    expect((await post(TOKEN)).status).toBe(204);
    // The log names the error, never the link.
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });

  it('takes a token’s shape only', () => {
    expect(isReportToken(TOKEN)).toBe(true);
    expect(isReportToken(`${TOKEN}x`)).toBe(false);
    expect(PATH).toBe(`/a/${TOKEN}`);
  });
});
