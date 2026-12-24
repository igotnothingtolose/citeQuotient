import { VIEW_SECTIONS, VIEW_SECTION_LABELS } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  issueViewLink,
  setViewPasscode,
  setViewSections,
  suggestPasscode,
} from '../../lib/reports/view-link';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';

/* The members' side of the live client view (step 13 section 4.7; F6-12): its page and its flows. */

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ host: 'app.example', 'x-forwarded-proto': 'https' })),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('../../app/(app)/actions', () => ({
  viewLinkAction: vi.fn(),
  viewSectionsAction: vi.fn(),
  viewPasscodeAction: vi.fn(),
}));

const { default: ShareLinkPage } =
  await import('../../app/(app)/w/[workspaceId]/projects/[projectId]/share/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const LINK = '6f1c2a3b-0000-4000-8000-0000000000d1';
// A token's shape (43 base64url characters), not a real one.
const TOKEN = 'test-live-view-token'.padEnd(43, '0');
const NORTHLIGHT = { id: W, name: 'Northlight' };

const link = {
  id: LINK,
  token: TOKEN,
  agency_path: 'northlight-digital',
  sections: ['tiles', 'trend', 'prompts'],
  has_passcode: false,
  views: 12,
  last_viewed_at: '2026-12-22T14:05:00Z',
  created_at: '2026-12-01T09:00:00Z',
};

let db: FakeDb;
const client = () => db.client;
const linkIs = (row: Partial<typeof link> | null) =>
  db.on('client_links', 'select', { data: row && { ...link, ...row }, error: null });
const planIs = (plan: string) =>
  db.onRpc('plan_usage', { data: [usageRow(plan, '2026-12-01T00:00:00Z')], error: null });

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  db.on('projects', 'select', {
    data: [{ id: PROJECT, brand_name: 'Corvana CRM', market: 'IN', language: 'en', status: 'active' }],
    error: null,
  });
  db.on('workspace_branding', 'select', { data: { display_name: 'Northlight Digital' }, error: null });
  planIs('starter');
  linkIs({});
});
afterEach(() => vi.restoreAllMocks());

async function page(overrides: Partial<WorkspaceSummary> = {}): Promise<string> {
  const workspace: WorkspaceSummary = {
    ...NORTHLIGHT,
    type: 'agency',
    status: 'active',
    billingCountry: 'IN',
    planId: 'starter',
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'member',
    ...overrides,
  };
  access.requireWorkspace.mockResolvedValue({ workspace });
  return renderToStaticMarkup(
    await ShareLinkPage({
      params: Promise.resolve({ workspaceId: W, projectId: PROJECT }),
      searchParams: Promise.resolve({}),
    }),
  );
}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/\s+/g, ' ');

describe('the Client view link page (F6-12)', () => {
  it('shares nothing until somebody creates the link', async () => {
    linkIs(null);
    const html = await page();
    expect(text(html)).toContain('No link yet Nothing of Corvana CRM is shared until you create one.');
    expect(text(html)).toContain('Create the link');
    expect(html).not.toContain('/live/');
    // The project's one live link, and no revoked one.
    const [read] = db.queriesOn('client_links', 'select');
    expect(filterValue(read!, 'eq', 'project_id')).toBe(PROJECT);
    expect(filterValue(read!, 'eq', 'kind')).toBe('view');
    expect(filterValue(read!, 'is', 'revoked_at')).toBeNull();
  });

  it('gives any member the link, how often it was opened and what it shows', async () => {
    const html = await page();
    const url = `https://app.example/live/northlight-digital/${TOKEN}`;
    expect(text(html)).toContain(
      'Client view link A live, view-only dashboard for Corvana CRM in Northlight Digital’s branding, updated after every check. Client logins come later.',
    );
    expect(html).toContain(`value="${url}"`);
    expect(html).toMatch(new RegExp(`<a class="btn pri" href="${url}" target="_blank" rel="noreferrer">`));
    expect(text(html)).toContain('Open as the client sees it');
    expect(text(html)).toContain('Created 1 Dec 2026 Views 12 · last 22 Dec 2026, 14:05 UTC');
    expect(text(html)).toContain(
      'Corvana CRM only. No sign-in, no editing, no settings or billing, no other client.',
    );
    expect(text(html)).toContain('A stopped link shows Northlight Digital’s contact details, never ours.');

    linkIs({ views: 0, last_viewed_at: null as never });
    expect(text(await page())).toContain('Views 0 · not opened yet');
  });

  it('ticks the sections the link shows, of the six there are', async () => {
    const html = await page();
    const boxes = [
      ...html.matchAll(/<label class="check"><input type="checkbox"( checked="")?\/><span>([^<]+)/g),
    ];
    expect(boxes.map(([, , label]) => label)).toEqual(
      VIEW_SECTIONS.map((section) => VIEW_SECTION_LABELS[section]),
    );
    expect(boxes.map(([, checked]) => checked !== undefined)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('says whether a passcode is asked for, and that it cannot be shown again', async () => {
    expect(text(await page())).toContain('Anyone with the link also needs the passcode. Off');
    linkIs({ has_passcode: true });
    const html = await page();
    expect(text(html)).toContain(
      'needs the passcode. On Only a scrambled form is kept, so it cannot be shown.',
    );
    expect(html).toMatch(/class="toggle" aria-label="Require a passcode" checked=""/);
    expect(text(html)).toContain('Choose your own');
  });

  it('calls it a share link for a brand’s own colleagues', async () => {
    planIs('brand');
    const html = text(await page({ type: 'brand', name: 'Corvana' }));
    expect(html).toContain('Share link A view-only link to share with colleagues who don’t need a login.');
    expect(html).toContain('Open as your colleagues see it');
    expect(html).toContain('Choose what your colleagues see. Changes apply at once.');
    expect(html).not.toContain('no other client');
    // Its display name counts on an Agency plan alone.
    expect(html).toContain('A stopped link shows Corvana’s contact details');
  });

  it('says whose branding the link carries on a plan that shows ours', async () => {
    planIs('trial');
    expect(text(await page())).toContain(
      'A live, view-only dashboard for Corvana CRM, updated after every check. It carries our branding on your current plan, and yours on a paid Agency plan.',
    );
  });

  it('says that the link has stopped while the workspace waits to be deleted', async () => {
    expect(text(await page())).not.toContain('scheduled for deletion');
    expect(text(await page({ status: 'deletion_scheduled' }))).toContain(
      'This workspace is scheduled for deletion, so the link shows your contact details instead.',
    );
  });
});

describe('a new link', () => {
  it('carries the name clients know the agency by, or the workspace’s on our plans', async () => {
    linkIs(null);
    expect(await issueViewLink(client(), NORTHLIGHT, PROJECT, '')).toEqual({ ok: true });
    planIs('trial');
    await issueViewLink(client(), NORTHLIGHT, PROJECT, '');
    expect(db.rpcCalls.filter(({ name }) => name === 'issue_view_link').map(({ args }) => args)).toEqual([
      { p_project_id: PROJECT, p_agency_path: 'northlight-digital' },
      { p_project_id: PROJECT, p_agency_path: 'northlight' },
    ]);
  });

  it('replaces the link this person saw, and never one a colleague made meanwhile', async () => {
    expect(await issueViewLink(client(), NORTHLIGHT, PROJECT, LINK)).toEqual({ ok: true });
    const issued = db.rpcCalls.length;
    // "Create the link" on a page from before it was there, and "Revoke" on one that has gone.
    for (const saw of ['', '6f1c2a3b-0000-4000-8000-0000000000d2'])
      expect(await issueViewLink(client(), NORTHLIGHT, PROJECT, saw)).toEqual({
        ok: false,
        error: WORKSPACE_MESSAGES.viewRevoked,
      });
    expect(db.rpcCalls).toHaveLength(issued);
  });

  it('asks the database nothing about what is no project', async () => {
    expect(await issueViewLink(client(), NORTHLIGHT, 'nonsense', '')).toMatchObject({ ok: false });
    expect(db.queriesOn('client_links', 'select')).toHaveLength(0);
  });

  it('passes on why the database refused', async () => {
    db.onRpc('issue_view_link', { data: null, error: { message: 'refused', hint: 'project_closed' } });
    expect(await issueViewLink(client(), NORTHLIGHT, PROJECT, LINK)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectClosed,
    });
  });
});

describe('what the link shows and asks', () => {
  it('sends the sections as ticked, and the database’s word when none is left', async () => {
    expect(await setViewSections(client(), LINK, ['tiles', 'fixes'])).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'set_view_sections', args: { p_link_id: LINK, p_sections: ['tiles', 'fixes'] } },
    ]);
    db.onRpc('set_view_sections', { data: null, error: { message: 'refused', hint: 'view_sections' } });
    expect(await setViewSections(client(), LINK, [])).toEqual({
      ok: false,
      error: 'Choose at least one section for the client to see.',
    });
  });

  it('gives a passcode back once, as a visitor will type it', async () => {
    expect(await setViewPasscode(client(), LINK, ' corvana 2026 ')).toEqual({
      ok: true,
      passcode: 'corvana 2026',
    });
    expect(await setViewPasscode(client(), LINK, null)).toEqual({ ok: true, passcode: null });
    expect(db.rpcCalls.map(({ args }) => args)).toEqual([
      { p_link_id: LINK, p_passcode: 'corvana 2026' },
      { p_link_id: LINK, p_passcode: null },
    ]);
    db.onRpc('set_view_passcode', { data: null, error: { message: 'refused', hint: 'view_passcode' } });
    expect(await setViewPasscode(client(), LINK, '  12 ')).toEqual({
      ok: false,
      error: 'Enter a passcode of 4 to 64 characters.',
    });
  });

  it('suggests six digits, the leading zeros too', () => {
    const suggested = Array.from({ length: 200 }, suggestPasscode);
    expect(suggested.every((passcode) => /^\d{6}$/.test(passcode))).toBe(true);
    expect(new Set(suggested).size).toBeGreaterThan(190);
  });

  it('never logs the passcode when something breaks', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.onRpc('set_view_passcode', { data: null, error: { code: '57014', message: 'timeout' } });
    expect(await setViewPasscode(client(), LINK, 'corvana 2026')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.unavailable,
    });
    expect(log.mock.calls.flat().join(' ')).not.toContain('corvana');
  });
});
