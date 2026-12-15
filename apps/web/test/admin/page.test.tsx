import { QUEUES } from '@cq/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';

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
    expect(html).not.toContain('$0.00');
  });

  it('warns when the workers’ monitor has stopped writing snapshots', async () => {
    db.on('ops_snapshots', 'select', { data: [snapshot({ taken_at: ago(20) })], error: null });
    const html = await render();
    expect(html).toContain('This snapshot is 20m 00s old.');
  });
});
