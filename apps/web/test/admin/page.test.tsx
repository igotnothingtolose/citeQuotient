import { QUEUES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { PLANS, usageRow } from '../workspaces/plan-rows';

const session = vi.hoisted(() => ({ requireConsentedUser: vi.fn(), getSessionUser: vi.fn() }));
const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/auth/session', () => session);
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { default: AdminPage } = await import('../../app/admin/page');

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    taken_at: ago(2),
    queues: Object.fromEntries(
      QUEUES.map((name) => [
        name,
        {
          waiting: name === 'collect' ? 14 : 0,
          active: 0,
          delayed: 0,
          failed: 0,
          oldest_waiting_seconds: name === 'collect' ? 125 : null,
          processed: ['submit', 'collect', 'fetch', 'alert'].includes(name),
        },
      ]),
    ),
    balance_micros: 142_600_000,
    daily_spend_micros: 3_840_000,
    daily_budget_micros: null,
    failure_rates: {
      chatgpt: { finished: 100, failed: 1 },
      gemini: { finished: 40, failed: 10 },
      ai_overview: { finished: 10, failed: 0 },
      ai_mode: { finished: 0, failed: 0 },
    },
    dead_letters: 1,
    ...overrides,
  };
}

const DEAD = {
  id: '00000000-0000-4000-8000-0000000000d1',
  queue: 'collect',
  job_id: 'collect:task-1',
  job_name: 'collect',
  data: { taskId: 'task-1' },
  error: 'DataForSEO did not answer',
  attempts: 5,
  failed_at: ago(30),
  state: 'dead',
  requested_at: null,
  resolved_at: null,
};

let db: FakeDb;

async function render(): Promise<string> {
  return renderToStaticMarkup(await AdminPage());
}

describe('/admin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = fakeDb();
    server.createClient.mockResolvedValue(db.client);
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'founder@example.com', name: null });
    db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
    db.onRpc('admin_workspaces', { data: [], error: null });
    db.onRpc('admin_tracking_volume', { data: [], error: null });
    db.on('plans', 'select', { data: PLANS, error: null });
  });

  it('asks for a signed-in person, and is not there for anyone but the founders', async () => {
    db.on('platform_admins', 'select', { data: [], error: null });
    await expect(AdminPage()).rejects.toThrow('not-found');
    expect(session.requireConsentedUser).toHaveBeenCalledWith('/admin');
    expect(db.queriesOn('ops_snapshots')).toEqual([]);
    expect(db.queriesOn('dead_letters')).toEqual([]);
  });

  it('shows queues, dead letters, the balance, the day’s spend and the failure rate per engine', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot()], error: null });
    db.on('dead_letters', 'select', { data: [DEAD], error: null }, { data: [], error: null });
    const html = await render();

    expect(html).toContain('Platform health');
    expect(html).toContain('Our team only. Customers never see this.');
    for (const name of QUEUES) expect(html).toContain(`<span class="mono">${name}</span>`);
    expect(html).toContain('2m 05s');
    expect(html).toContain('no worker yet');
    expect(html).toContain('$142.60');
    expect(html).toContain('$3.84');
    expect(html).toContain('no daily budget set');
    expect(html).toContain('25.0%');
    expect(html).toContain('too few to alert');
    expect(html).toContain('No tasks ended');
    expect(html).toContain('collect:task-1');
    expect(html).toContain('Inspect');
    expect(html).toContain('&quot;taskId&quot;: &quot;task-1&quot;');
    expect(html).toContain('>Retry<');
    expect(html).toContain('>Discard<');
    expect(html).toContain('No open alerts.');
  });

  it('shows the pause with its reason, and lets resuming settle its alert', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot()], error: null });
    db.on('ops_flags', 'select', {
      data: [{ value: { code: 40210, message: 'Insufficient funds.', since: ago(9) }, updated_at: ago(9) }],
      error: null,
    });
    db.on(
      'ops_alerts',
      'select',
      {
        data: [
          {
            id: '00000000-0000-4000-8000-0000000000a1',
            kind: 'payment_required',
            subject: '',
            message: 'DataForSEO refused tasks for lack of funds (40210).',
            raised_at: ago(9),
            last_seen_at: ago(9),
            times_seen: 1,
            resolved_at: null,
          },
        ],
        error: null,
      },
      { data: [], error: null },
    );
    const html = await render();
    expect(html).toContain('New submissions are paused.');
    expect(html).toContain('(40210)');
    expect(html).toContain('Insufficient funds.');
    expect(html).toContain('Resume submissions');
    expect(html).toContain('Out of funds');
    expect(html).toContain('Resolved by resuming');
  });

  it('says what it does not know before the workers have reported', async () => {
    const html = await render();
    expect(html).toContain('The workers have not reported yet.');
    expect(html).toContain('No snapshot yet');
    expect(html).toContain('Not read');
    expect(html).toContain('No dead letters');
    // No unknown amount shows as zero; the planned volume's "$0.0017 an answer" is a rate, not one.
    expect(html).not.toMatch(/\$0\.00(?!\d)/);
  });

  it('warns when the workers’ monitor has stopped writing snapshots', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot({ taken_at: ago(20) })], error: null });
    const html = await render();
    expect(html).toContain('This snapshot is 20m 00s old.');
  });
});

describe('/admin: workspaces, pilots and plans (step 07 section 4.6)', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const workspace = (
    id: string,
    name: string,
    type: 'agency' | 'brand',
    usage: ReturnType<typeof usageRow>,
    extra: Record<string, unknown> = {},
  ) => ({
    ...usage,
    id,
    name,
    type,
    status: 'active',
    billing_country: 'IN',
    created_at: daysAgo(10),
    owner_email: `owner@${name.toLowerCase().replace(/\s+/g, '')}.example`,
    custom_limits: null,
    ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    db = fakeDb();
    server.createClient.mockResolvedValue(db.client);
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'founder@example.com', name: null });
    db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
    db.on('plans', 'select', { data: PLANS, error: null });
    db.onRpc('admin_tracking_volume', { data: [], error: null });
  });

  it('lists every workspace with its Owner, plan and usage against the limits', async () => {
    db.onRpc('admin_workspaces', {
      data: [
        workspace(
          'w-pilot',
          'Northlight Digital',
          'agency',
          usageRow('pilot', daysAgo(10), { projects_used: 2, prompts_used: 40, audits_used: 3 }),
        ),
        workspace('w-scale', 'Lakeview Media', 'agency', usageRow('scale', daysAgo(40)), {
          custom_limits: { prompts: 1200, audits: null },
        }),
        workspace('w-new', 'Brindle', 'brand', {
          ...usageRow('brand', daysAgo(1)),
          plan_id: null,
          plan_name: null,
          kind: null,
          started_at: null,
          ends_at: null,
          period_start: null,
          period_end: null,
        }),
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('href="#workspaces"');
    expect(html).toContain('Northlight Digital');
    expect(html).toContain('owner@northlightdigital.example');
    expect(html).toContain('Pilot · 20 days left');
    expect(html).toContain('White-label');
    expect(html).toContain('2 of 3 client projects');
    expect(html).toContain('40 of 100 prompts');
    expect(html).toContain('3 of 10 audits');
    expect(html).toContain('Own limits: 1,200 prompts, audits not limited');
    expect(html).toContain('Nothing can be added until the workspace has a plan.');
    expect(html.match(/>Change plan</g)?.length).toBe(3 * 2);
    // Only the pilot has an end to extend.
    expect(html).toContain('The pilot ends on');
    expect(html.match(/>Extend</g)?.length).toBe(2);
    // An agency is offered the agency plans and the trial; a brand the brand plans.
    expect(html).toContain('<option value="scale">Agency Scale</option>');
    expect(html).toContain(
      '<option value="free" selected="">Free</option><option value="brand">Brand</option>',
    );
    expect(html).not.toContain('<option value="brand">Brand</option><option value="starter">');
  });

  it('sets up pilots on the pilot plan’s terms, from the plans table', async () => {
    db.onRpc('admin_workspaces', { data: [], error: null });
    const html = await render();
    expect(html).toContain('No workspaces yet');
    expect(html).toContain('New pilot workspace');
    expect(html).toContain(
      'free for 30 days: 3 client projects, 100 prompts, 10 audits, white-label reports',
    );
    expect(html).toContain('Its Owner signs up and confirms their email first.');
    expect(html).toContain('<option value="IN" selected="">India</option>');
    expect(html).toContain('Create pilot workspace');
  });
});

describe('/admin: the planned tracking volume (step 08 section 7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db = fakeDb();
    server.createClient.mockResolvedValue(db.client);
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'founder@example.com', name: null });
    db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
    db.on('plans', 'select', { data: PLANS, error: null });
    db.onRpc('admin_workspaces', { data: [], error: null });
  });

  const row = (project: string, name: string, weekly: number, daily: number, tracking = true) => ({
    workspace_id: '6f1c2a3b-0000-4000-8000-000000000009',
    workspace_name: 'Fernhill Growth Partners',
    workspace_type: 'agency',
    plan_name: tracking ? 'Agency Growth' : 'Free',
    tracking,
    project_id: project,
    project_name: name,
    weekly_prompts: weekly,
    daily_prompts: daily,
  });

  it('plans a Growth-sized project at the volume formula’s answers and cost (F2-18)', async () => {
    db.onRpc('admin_tracking_volume', {
      data: [
        row('7a2b3c4d-0000-4000-8000-0000000000a1', 'Ledgerline', 270, 30),
        row('7a2b3c4d-0000-4000-8000-0000000000a2', 'Untracked brand', 4, 0, false),
      ],
      error: null,
    });
    const html = await render();
    expect(html).toContain('Tracking volume, planned');
    expect(html).toContain(
      '$0.0017 an answer (DataForSEO’s $0.0012 and up to $0.0005 of extraction), 4.33 weeks',
    );
    expect(html).toContain('270 weekly · 30 daily');
    expect(html).toContain('Daily prompts every day at 02:00 UTC');
    expect(html).toContain('17,629<br/><span class="small muted">24,829 at 3 daily runs</span>');
    expect(html).toContain('$29.97<br/><span class="small muted">$42.21 at 3 daily runs</span>');
    expect(html).toContain('Free, which does not track');
    expect(html).toContain('Not tracked');
    // The untracked project adds nothing to the total.
    expect(html).toContain('<b>1</b> project tracked, weekly checks on');
    expect(html).toContain('<b>17,629</b> answers and <b>$29.97</b> a month planned');
  });
});
