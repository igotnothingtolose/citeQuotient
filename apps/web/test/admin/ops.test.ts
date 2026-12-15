import { QUEUES } from '@cq/core';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_MESSAGES,
  DEAD_LETTERS_SHOWN,
  SNAPSHOT_STALE_SECONDS,
  deadLettersByQueue,
  fetchOpsView,
  formatAge,
  formatRate,
  isPlatformAdmin,
  pauseFrom,
  requestDeadLetterAction,
  resolveAlert,
  resumeSubmissions,
  snapshotHealth,
  type DeadLetter,
} from '../../lib/admin/ops';
import { fakeDb, filterValue } from '../workspaces/fake-db';

const NOW = new Date('2026-12-15T10:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const queue = (overrides: Record<string, unknown> = {}) => ({
  waiting: 0,
  active: 0,
  delayed: 0,
  failed: 0,
  oldest_waiting_seconds: null,
  processed: true,
  ...overrides,
});

function snapshotRow(overrides: Record<string, unknown> = {}) {
  return {
    taken_at: minutesAgo(2),
    queues: Object.fromEntries(QUEUES.map((name) => [name, queue()])),
    balance_micros: 142_600_000,
    daily_spend_micros: 3_840_000,
    daily_budget_micros: 10_000_000,
    failure_rates: {
      chatgpt: { finished: 100, failed: 1, rate: 0.01 },
      gemini: { finished: 40, failed: 10, rate: 0.25 },
      ai_overview: { finished: 10, failed: 5, rate: 0.5 },
      ai_mode: { finished: 0, failed: 0, rate: null },
    },
    dead_letters: 1,
    ...overrides,
  };
}

function letter(overrides: Partial<DeadLetter> = {}): DeadLetter {
  return {
    id: '00000000-0000-4000-8000-0000000000d1',
    queue: 'collect',
    job_id: 'collect:task-1',
    job_name: 'collect',
    data: { taskId: 'task-1' },
    error: 'DataForSEO did not answer',
    attempts: 5,
    failed_at: minutesAgo(30),
    state: 'dead',
    requested_at: null,
    resolved_at: null,
    ...overrides,
  };
}

describe('snapshotHealth (what the workers saw)', () => {
  it('lists every queue in the app’s order, then any other the worker reported', () => {
    const health = snapshotHealth(
      snapshotRow({ queues: { zeta: queue(), submit: queue({ waiting: 3 }), alpha: queue() } }),
      NOW,
    );
    expect(health.queues.map((q) => q.name)).toEqual([...QUEUES, 'alpha', 'zeta']);
    expect(health.queues[0]).toMatchObject({ name: 'submit', waiting: 3 });
  });

  it('keeps a count the snapshot does not give unknown, never 0 (SP-35)', () => {
    const health = snapshotHealth(
      snapshotRow({ queues: { collect: { waiting: 'many', active: -1 } }, balance_micros: null }),
      NOW,
    );
    const collect = health.queues.find((q) => q.name === 'collect');
    expect(collect).toMatchObject({ waiting: null, active: null, delayed: null, failed: null });
    expect(health.queues.find((q) => q.name === 'submit')?.waiting).toBeNull();
    expect(health.balanceMicros).toBeNull();
  });

  it('marks a queue slow at the alert threshold, but only one a worker processes', () => {
    const health = snapshotHealth(
      snapshotRow({
        queues: {
          collect: queue({ waiting: 4, oldest_waiting_seconds: 15 * 60 }),
          submit: queue({ waiting: 1, oldest_waiting_seconds: 15 * 60 - 1 }),
          extract: queue({ waiting: 9, oldest_waiting_seconds: 3600, processed: false }),
        },
      }),
      NOW,
    );
    const by = (name: string) => health.queues.find((q) => q.name === name);
    expect(by('collect')).toMatchObject({ slow: true, processed: true });
    expect(by('submit')?.slow).toBe(false);
    expect(by('extract')).toMatchObject({ slow: false, processed: false, oldestWaitingSeconds: 3600 });
  });

  it('works out failure rates in the metric layer, with "no tasks ended" rather than 0%', () => {
    const health = snapshotHealth(snapshotRow(), NOW);
    const by = (engine: string) => health.engines.find((e) => e.engine === engine);
    expect(health.engines.map((e) => e.label)).toEqual(['ChatGPT', 'Gemini', 'AI Overviews', 'AI Mode']);
    expect(by('chatgpt')).toMatchObject({ rate: 0.01, alarming: false, tooFew: false });
    expect(by('gemini')).toMatchObject({ rate: 0.25, alarming: true });
    // Half failed, but 10 tasks are too few to alert on.
    expect(by('ai_overview')).toMatchObject({ rate: 0.5, alarming: false, tooFew: true });
    expect(by('ai_mode')).toMatchObject({ finished: 0, rate: null, alarming: false });
  });

  it('ignores a stored rate that disagrees with the counts', () => {
    const health = snapshotHealth(
      snapshotRow({ failure_rates: { chatgpt: { finished: 50, failed: 25, rate: 0 } } }),
      NOW,
    );
    expect(health.engines[0]).toMatchObject({ rate: 0.5, alarming: true });
    expect(health.engines[1]).toMatchObject({ finished: 0, rate: null });
  });

  it('calls a snapshot stale after three missed monitor runs', () => {
    expect(snapshotHealth(snapshotRow({ taken_at: minutesAgo(15) }), NOW)).toMatchObject({
      ageSeconds: SNAPSHOT_STALE_SECONDS,
      stale: false,
    });
    expect(snapshotHealth(snapshotRow({ taken_at: minutesAgo(16) }), NOW).stale).toBe(true);
  });
});

describe('pauseFrom', () => {
  it('reads the switch as the workers set it', () => {
    expect(pauseFrom(null)).toBeNull();
    expect(
      pauseFrom({
        value: { code: 40210, message: 'Insufficient funds.', since: minutesAgo(60) },
        updated_at: minutesAgo(1),
      }),
    ).toEqual({ code: 40210, message: 'Insufficient funds.', since: minutesAgo(60) });
    expect(pauseFrom({ value: { code: 0, message: ' ' }, updated_at: minutesAgo(5) })).toEqual({
      code: null,
      message: null,
      since: minutesAgo(5),
    });
  });
});

describe('formatting', () => {
  it('writes ages compactly', () => {
    expect(formatAge(null)).toBe('—');
    expect(formatAge(45)).toBe('45s');
    expect(formatAge(125)).toBe('2m 05s');
    expect(formatAge(3 * 3600 + 20 * 60)).toBe('3h 20m');
    expect(formatAge(52 * 3600)).toBe('2d 4h');
  });

  it('writes rates with one decimal', () => {
    expect(formatRate(0.25)).toBe('25.0%');
    expect(formatRate(1 / 3)).toBe('33.3%');
  });

  it('counts dead letters per queue', () => {
    const counts = deadLettersByQueue([letter(), letter({ id: 'b' }), letter({ queue: 'fetch' })]);
    expect([...counts]).toEqual([
      ['collect', 2],
      ['fetch', 1],
    ]);
  });
});

describe('isPlatformAdmin', () => {
  it('asks for the person’s own row in platform_admins', async () => {
    const db = fakeDb();
    db.on('platform_admins', 'select', { data: [{ user_id: 'u1' }], error: null });
    expect(await isPlatformAdmin(db.client, 'u1')).toBe(true);
    const [query] = db.queriesOn('platform_admins');
    expect(filterValue(query!, 'eq', 'user_id')).toBe('u1');
  });

  it('says no when the database shows no row, and fails loudly on an error', async () => {
    const db = fakeDb();
    expect(await isPlatformAdmin(db.client, 'u1')).toBe(false);
    db.on('platform_admins', 'select', { data: null, error: { code: '42501', message: 'denied' } });
    await expect(isPlatformAdmin(db.client, 'u1')).rejects.toThrow('Founder access could not be checked');
  });
});

describe('fetchOpsView', () => {
  it('reads the latest snapshot, the pause switch, the alerts and the dead letters', async () => {
    const db = fakeDb();
    db.on('ops_snapshots', 'select', { data: [snapshotRow()], error: null });
    db.on('ops_flags', 'select', {
      data: [
        {
          value: { code: 40200, message: 'Payment required.', since: minutesAgo(9) },
          updated_at: minutesAgo(9),
        },
      ],
      error: null,
    });
    const open = { id: 'a1', kind: 'payment_required', subject: '', message: 'Paused', resolved_at: null };
    const done = {
      id: 'a2',
      kind: 'queue_delay',
      subject: 'collect',
      message: 'Slow',
      resolved_at: minutesAgo(3),
    };
    db.on('ops_alerts', 'select', { data: [open], error: null }, { data: [done], error: null });
    db.on(
      'dead_letters',
      'select',
      { data: [letter()], error: null },
      { data: [letter({ id: 'old', state: 'retried', resolved_at: minutesAgo(50) })], error: null },
    );

    const view = await fetchOpsView(db.client, NOW);

    expect(view.snapshot?.balanceMicros).toBe(142_600_000);
    expect(view.pause).toEqual({ code: 40200, message: 'Payment required.', since: minutesAgo(9) });
    expect(view.openAlerts).toEqual([open]);
    expect(view.resolvedAlerts).toEqual([done]);
    expect(view.deadLetters.map((l) => l.id)).toEqual([letter().id]);
    expect(view.moreDeadLetters).toBe(false);
    expect(view.settledDeadLetters.map((l) => l.id)).toEqual(['old']);

    const [snapshotQuery] = db.queriesOn('ops_snapshots');
    expect(snapshotQuery!.filters).toContainEqual(['order', 'taken_at', { ascending: false }]);
    expect(filterValue(snapshotQuery!, 'limit', 'limit')).toBe(1);
    expect(filterValue(db.queriesOn('ops_flags')[0]!, 'eq', 'key')).toBe('submissions_paused');
    const [openQuery, resolvedQuery] = db.queriesOn('ops_alerts');
    expect(openQuery!.filters).toContainEqual(['is', 'resolved_at', null]);
    expect(resolvedQuery!.filters).toContainEqual(['not.is', 'resolved_at', null]);
    const [waitingQuery, settledQuery] = db.queriesOn('dead_letters');
    expect(filterValue(waitingQuery!, 'in', 'state')).toEqual([
      'dead',
      'retry_requested',
      'discard_requested',
    ]);
    expect(filterValue(waitingQuery!, 'limit', 'limit')).toBe(DEAD_LETTERS_SHOWN + 1);
    expect(filterValue(settledQuery!, 'in', 'state')).toEqual(['retried', 'discarded']);
    // Who asked for an action is not needed on the page.
    expect(waitingQuery!.columns).not.toContain('requested_by');
  });

  it('shows nothing it does not have: no snapshot, no pause, no alerts', async () => {
    const view = await fetchOpsView(fakeDb().client, NOW);
    expect(view).toEqual({
      snapshot: null,
      pause: null,
      openAlerts: [],
      resolvedAlerts: [],
      deadLetters: [],
      moreDeadLetters: false,
      settledDeadLetters: [],
    });
  });

  it('says when more dead letters wait than it lists', async () => {
    const db = fakeDb();
    const many = Array.from({ length: DEAD_LETTERS_SHOWN + 1 }, (_, i) => letter({ id: `d${i}` }));
    db.on('dead_letters', 'select', { data: many, error: null }, { data: [], error: null });
    const view = await fetchOpsView(db.client, NOW);
    expect(view.deadLetters).toHaveLength(DEAD_LETTERS_SHOWN);
    expect(view.moreDeadLetters).toBe(true);
  });

  it('fails loudly when a read fails, rather than showing an empty console', async () => {
    const db = fakeDb();
    db.on('ops_alerts', 'select', { data: null, error: { code: '57014', message: 'timeout' } });
    await expect(fetchOpsView(db.client, NOW)).rejects.toThrow(
      'The operations view could not be read (57014)',
    );
  });
});

describe('the founders’ actions', () => {
  it('asks the database to retry or discard a dead letter', async () => {
    const db = fakeDb();
    expect(await requestDeadLetterAction(db.client, 'd1', 'retry')).toEqual({ ok: true });
    expect(await requestDeadLetterAction(db.client, 'd1', 'discard')).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'request_dead_letter_action', args: { p_id: 'd1', p_action: 'retry' } },
      { name: 'request_dead_letter_action', args: { p_id: 'd1', p_action: 'discard' } },
    ]);
  });

  it('says plainly why the database refused', async () => {
    const db = fakeDb();
    const refusal = (code: string) => ({ data: null, error: { code, message: 'refused' } });
    db.onRpc('request_dead_letter_action', refusal('P0002'));
    expect(await requestDeadLetterAction(db.client, 'd1', 'retry')).toEqual({
      ok: false,
      error: ADMIN_MESSAGES.settled,
    });
    db.onRpc('resume_submissions', refusal('42501'));
    expect(await resumeSubmissions(db.client)).toEqual({ ok: false, error: ADMIN_MESSAGES.notFounder });
    db.onRpc('resolve_ops_alert', refusal('22023'));
    expect(await resolveAlert(db.client, 'a1')).toEqual({ ok: false, error: ADMIN_MESSAGES.invalid });
    db.onRpc('resolve_ops_alert', refusal('08006'));
    expect(await resolveAlert(db.client, 'a1')).toEqual({ ok: false, error: ADMIN_MESSAGES.failed });
  });

  it('resumes submissions and resolves alerts through their functions', async () => {
    const db = fakeDb();
    expect(await resumeSubmissions(db.client)).toEqual({ ok: true });
    expect(await resolveAlert(db.client, 'a1')).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'resume_submissions', args: undefined },
      { name: 'resolve_ops_alert', args: { p_id: 'a1' } },
    ]);
  });
});
