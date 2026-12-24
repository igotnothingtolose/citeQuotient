import { oneClickUnsubscribePath, unsubscribePath } from '@cq/core';
import { PRODUCT } from '@cq/ui';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportEmails } from '../../lib/supabase/database';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

/*
 * The way out of a report's emails (step 13 section 4.9; F6-14): the page behind the link at their foot,
 * and the mail program's own button (RFC 8058). What the database makes of either is tested in packages/db.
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

const page = await import('../../app/(shared)/u/[token]/page');
const { changeReportEmails } = await import('../../app/(shared)/u/[token]/actions');
const oneClick = await import('../../app/(shared)/u/[token]/one-click/route');

// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-unsubscribe-token'.padEnd(43, '0');
const emails = (over: Partial<ReportEmails> = {}): ReportEmails => ({
  on: true,
  can_resume: false,
  project: 'Corvana CRM',
  agency: {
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
  },
  ...over,
});

let db: FakeDb;
const answers = (data: ReportEmails | null) => db.onRpc('report_emails', { data, error: null });
const render = async (token = TOKEN) =>
  renderToStaticMarkup(
    await page.default({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) }),
  );
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  answers(emails());
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the page behind the unsubscribe link', () => {
  it('asks first, in the agency’s name: opening it stops nothing', async () => {
    const html = await render();
    expect(db.rpcCalls).toEqual([{ name: 'report_emails', args: { p_token: TOKEN } }]);
    expect(text(html)).toContain('Northlight Digital Stop these emails?');
    expect(text(html)).toContain('Northlight Digital sends you the AI visibility reports on Corvana CRM.');
    expect(text(html)).toContain('Stop the emails');
    expect(html.toLowerCase()).not.toContain(PRODUCT.name.toLowerCase());
    expect(page.metadata).toMatchObject({
      title: { absolute: 'Report emails' },
      referrer: 'no-referrer',
      robots: { index: false },
    });
  });

  it('lets a reader who stopped them start again', async () => {
    answers(emails({ on: false, can_resume: true }));
    const said = text(await render());
    expect(said).toContain('You won’t get these emails any more');
    expect(said).toContain('Northlight Digital can see that you stopped them');
    expect(said).toContain('Send them again');
  });

  it('says whom to ask when it was not the reader who stopped them', async () => {
    answers(emails({ on: false }));
    const html = await render();
    expect(text(html)).toContain('These emails are off');
    expect(text(html)).toContain('ask Northlight Digital at hello@northlight.example');
    expect(html).not.toContain('<button');
  });

  it('is “not found” for a token nobody was sent, and never looks up a malformed one', async () => {
    answers(null);
    await expect(render()).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);
    await expect(render(`${TOKEN}x`)).rejects.toThrow('not-found');
    expect(db.rpcCalls).toHaveLength(1);
    db.onRpc('report_emails', { data: null, error: { message: 'connection lost' } });
    await expect(render()).rejects.toThrow('Could not read a reader');
  });
});

describe('its button', () => {
  it('stops the emails or starts them again, then shows how things stand', async () => {
    for (const on of [false, true]) {
      db.rpcCalls.length = 0;
      await expect(changeReportEmails(TOKEN, on)).rejects.toThrow(`redirect:${unsubscribePath(TOKEN)}`);
      expect(db.rpcCalls).toEqual([{ name: 'set_report_emails', args: { p_token: TOKEN, p_on: on } }]);
    }
  });

  it('never says it worked when it did not', async () => {
    db.onRpc('set_report_emails', { data: null, error: { code: '57014', message: `timed out on ${TOKEN}` } });
    const failure = await changeReportEmails(TOKEN, false).catch((error: unknown) => String(error));
    expect(failure).toContain('Could not change a reader’s report emails: 57014');
    expect(failure).not.toContain(TOKEN);
  });
});

describe('a mail program’s own button (RFC 8058)', () => {
  const ctx = (token = TOKEN) => ({ params: Promise.resolve({ token }) });
  const request = (method: string) =>
    new Request(`https://app.example.com${oneClickUnsubscribePath(TOKEN)}`, {
      method,
      ...(method === 'POST' ? { body: 'List-Unsubscribe=One-Click' } : {}),
    });

  it('stops them at once, with no page in between', async () => {
    const response = await oneClick.POST(request('POST'), ctx());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('');
    expect(db.rpcCalls).toEqual([{ name: 'set_report_emails', args: { p_token: TOKEN, p_on: false } }]);
    // A token nobody was sent stops nothing, and is not told so.
    expect((await oneClick.POST(request('POST'), ctx('nobody'))).status).toBe(200);
    expect(db.rpcCalls).toHaveLength(1);
  });

  it('is asked to try again when it could not be done', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.onRpc('set_report_emails', { data: null, error: { code: '57014', message: `timed out on ${TOKEN}` } });
    expect((await oneClick.POST(request('POST'), ctx())).status).toBe(503);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
  });

  it('leads a person who opens its address to the page that asks', async () => {
    const response = await oneClick.GET(request('GET'), ctx());
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(unsubscribePath(TOKEN));
    expect(db.rpcCalls).toEqual([]);
  });
});
