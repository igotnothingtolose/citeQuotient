import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from '../../lib/format';
import type { WorkspaceSummary } from '../../lib/workspaces/access';
import { AUDIT, AUDIT_PROJECT, auditRow } from '../audits/rows';
import { fakeDb, type FakeDb } from './fake-db';
import { usageRow } from './plan-rows';

const access = vi.hoisted(() => ({ requireWorkspace: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
const projects = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock('../../lib/workspaces/access', () => access);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('../../lib/workspaces/projects', () => projects);
vi.mock('../../app/(app)/actions', () => ({
  fileSiteCheckAction: vi.fn(),
  fileNameCheckAction: vi.fn(),
  fileFactsReadAction: vi.fn(),
  readSetupAction: vi.fn(),
  saveSetupAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  useRouter: () => ({ push: vi.fn() }),
}));

const { default: NewProjectPage } = await import('../../app/(app)/w/[workspaceId]/projects/new/page');

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const params = { params: Promise.resolve({ workspaceId: W }), searchParams: Promise.resolve({}) };

function workspace(overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary {
  return {
    id: W,
    type: 'agency',
    name: 'Northlight Digital',
    status: 'active',
    billingCountry: 'IN',
    planId: 'starter',
    deletionScheduledFor: null,
    createdAt: '2026-12-01T00:00:00Z',
    role: 'owner',
    ...overrides,
  };
}

let db: FakeDb;
function signedIn(summary: WorkspaceSummary) {
  access.requireWorkspace.mockResolvedValue({
    user: { id: 'u1', email: 'priya@northlight.example', name: 'Priya Shah' },
    workspace: summary,
    workspaces: [summary],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db = fakeDb();
  server.createClient.mockResolvedValue(db.client);
  projects.listProjects.mockResolvedValue([]);
});

describe('guided project setup (step 07 section 4.2)', () => {
  it('opens on the Domain stage, with the plan’s room in the prototype’s words', async () => {
    signedIn(workspace());
    db.onRpc('plan_usage', {
      data: [usageRow('starter', '2026-12-01T00:00:00Z', { projects_used: 2, prompts_used: 40 })],
      error: null,
    });
    const html = renderToStaticMarkup(await NewProjectPage(params));
    expect(html).toContain('New client project');
    expect(html).toContain('2 of 5 projects used on Agency Starter');
    expect(html).toContain('Every domain is checked before tracking starts');
    expect(html).toMatch(/<li class="on" aria-current="step"><i aria-hidden="true">1<\/i>Domain<\/li>/);
    for (const stage of ['Rivals', 'Aliases', 'Facts sheet', 'Prompts'])
      expect(html).toContain(`${stage}</li>`);
    expect(html).toContain('Check domain');
    expect(html).toContain('>India<');
    expect(html).toContain('>English and Hinglish<');
  });

  it('shows a brand workspace “Set up your brand”, and sends one with its project to it', async () => {
    signedIn(workspace({ type: 'brand', planId: 'brand' }));
    db.onRpc('plan_usage', { data: [usageRow('brand', '2026-12-01T00:00:00Z')], error: null });
    expect(renderToStaticMarkup(await NewProjectPage(params))).toContain('Set up your brand');

    projects.listProjects.mockResolvedValue([{ id: P, name: 'Plum' }]);
    await expect(NewProjectPage(params)).rejects.toThrow(`redirect:/w/${W}/projects/${P}`);
  });

  it('shows the upgrade prompt at the project limit, and keeps tracking running (F8-08)', async () => {
    signedIn(workspace());
    db.onRpc('plan_usage', {
      data: [usageRow('starter', '2026-12-01T00:00:00Z', { projects_used: 5 })],
      error: null,
    });
    const html = renderToStaticMarkup(await NewProjectPage(params));
    expect(html).toContain('You’ve reached 5 client projects');
    expect(html).toContain('tracking for your current projects keeps running either way');
    expect(html).toContain(`href="/w/${W}/billing"`);
    expect(html).toContain('See plans');
    expect(html).not.toContain('Check domain');
  });

  it('tells a member at the limit that only the Owner changes the plan', async () => {
    signedIn(workspace({ role: 'member' }));
    db.onRpc('plan_usage', {
      data: [usageRow('starter', '2026-12-01T00:00:00Z', { projects_used: 5 })],
      error: null,
    });
    const html = renderToStaticMarkup(await NewProjectPage(params));
    expect(html).toContain('Only the workspace’s Owner can change its plan.');
    expect(html).not.toContain('See plans');
  });

  it('says so before setup when there is no plan, or the trial has ended', async () => {
    signedIn(workspace({ planId: null }));
    db.onRpc('plan_usage', {
      data: [{ ...usageRow('starter', '2026-12-01T00:00:00Z'), plan_id: null, plan_name: null, kind: null }],
      error: null,
    });
    expect(renderToStaticMarkup(await NewProjectPage(params))).toContain('Choose a plan first');

    signedIn(workspace({ planId: 'trial' }));
    db.onRpc('plan_usage', {
      data: [usageRow('trial', '2026-11-01T00:00:00Z', { ended: true })],
      error: null,
    });
    const ended = renderToStaticMarkup(await NewProjectPage(params));
    expect(ended).toContain('This workspace’s plan has ended');
    expect(ended).toContain('nothing has been deleted');
  });
});

describe('guided project setup of an audited brand (step 10; F8-01, F8-04, F8-06)', () => {
  const from = (audit: string) => ({ ...params, searchParams: Promise.resolve({ audit }) });
  const usage = (plan: string) =>
    db.onRpc('plan_usage', { data: [usageRow(plan, '2026-12-01T00:00:00Z')], error: null });

  it('starts from the audit’s details, and checks its domain again once the check is gone', async () => {
    signedIn(workspace());
    usage('starter');
    db.on('audits', 'select', { data: [auditRow({ market: 'UK', language: 'hinglish' })], error: null });
    const html = renderToStaticMarkup(await NewProjectPage(from(AUDIT)));
    expect(html).toContain(
      'Starting from the audit of Lakeview Yoga. Every domain is checked before tracking starts.',
    );
    expect(html).toContain('value="lakeviewyoga.in"');
    expect(html).toContain('value="Lakeview Yoga"');
    expect(html).toContain('value="Yoga studio"');
    expect(html).toContain('<option value="UK" selected="">United Kingdom</option>');
    expect(html).toContain('<option value="hinglish" selected="">Hinglish</option>');
    expect(html).toContain('Check domain');
    expect(html).not.toContain('was checked for the audit');
    expect(access.requireWorkspace).toHaveBeenCalledWith(W, `/w/${W}/projects/new?audit=${AUDIT}`);
  });

  it('offers the audits nobody tracks yet when setup is opened on its own', async () => {
    signedIn(workspace({ type: 'brand', planId: 'trial' }));
    usage('trial');
    db.on('audits', 'select', {
      data: [
        auditRow(),
        auditRow({ id: P, domain: 'tarango.in', brand_name: 'Tarango', tracked_project_id: P }),
      ],
      error: null,
    });
    const html = renderToStaticMarkup(await NewProjectPage(params));
    expect(html).toContain('Already audited?');
    expect(html).toContain(`href="/w/${W}/projects/new?audit=${AUDIT}"`);
    expect(html).toContain(`Lakeview Yoga, ${formatDate(auditRow().published_at!)}`);
    expect(html).not.toContain('Tarango');
    // Once one is chosen there is nothing more to offer.
    db.on('audits', 'select', { data: [auditRow()], error: null });
    expect(renderToStaticMarkup(await NewProjectPage(from(AUDIT)))).not.toContain('Already audited?');
  });

  it('opens the client already made from it', async () => {
    signedIn(workspace());
    usage('starter');
    db.on('audits', 'select', { data: [auditRow({ tracked_project_id: AUDIT_PROJECT })], error: null });
    await expect(NewProjectPage(from(AUDIT))).rejects.toThrow(`redirect:/w/${W}/projects/${AUDIT_PROJECT}`);
  });

  it('is an ordinary setup for an audit that is not out yet, not ours, or no audit at all', async () => {
    signedIn(workspace());
    usage('starter');
    db.on('audits', 'select', { data: [auditRow({ state: 'collecting' })], error: null });
    for (const audit of [AUDIT, 'nonsense']) {
      const html = renderToStaticMarkup(await NewProjectPage(from(audit)));
      expect(html).toContain('so nothing silently tracks the wrong site');
      expect(html).not.toContain('Lakeview Yoga');
    }
    db.on('audits', 'select', { data: [], error: null });
    expect(renderToStaticMarkup(await NewProjectPage(from(AUDIT)))).not.toContain('Lakeview Yoga');
  });

  it('shows the Free plan, which tracks nothing, what would', async () => {
    signedIn(workspace({ type: 'brand', planId: 'free' }));
    usage('free');
    db.on('audits', 'select', { data: [auditRow()], error: null });
    const html = renderToStaticMarkup(await NewProjectPage(from(AUDIT)));
    expect(html).toContain('Free has no projects');
    expect(html).toContain('See plans');
  });
});
