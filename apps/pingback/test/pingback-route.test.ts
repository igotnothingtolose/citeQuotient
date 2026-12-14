import { describe, expect, it, vi } from 'vitest';
import { createApp, MAX_TAG_LENGTH, type AppDeps } from '../src/app';
import { FakePingbackStore } from './fake-store';

const SECRET = 's'.repeat(64);
const TEST_TOKEN = 't'.repeat(40);
const TASK_ID = '12041753-3391-0626-0000-2d89df997c2a';
const AT = new Date('2026-12-14T09:30:00.123Z');

function setup(options: { env?: AppDeps['env']; store?: FakePingbackStore | null } = {}) {
  const store = options.store === null ? undefined : (options.store ?? new FakePingbackStore());
  const lines: string[] = [];
  const deps = {
    env: options.env ?? { APP_ENV: 'test' as const, PINGBACK_SECRET: SECRET },
    sendTestError: vi.fn(() => Promise.resolve({ eventId: 'event-1', delivered: true })),
    reportError: vi.fn(),
    pingbacks: store,
    log: (line: string) => lines.push(line),
    now: () => AT,
    queueTimeoutMs: 50,
  };
  return { app: createApp(deps), deps, store, lines };
}

/** The URL DataForSEO calls once it has filled in $id and $tag. */
function pingbackUrl(params: { token?: string; id?: string; tag?: string }): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, value);
  return `/dataforseo/pingback?${query.toString()}`;
}

const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line) as Record<string, unknown>);

describe('GET /dataforseo/pingback (SP-09, step 02 section 4.2)', () => {
  it('queues one collect job for the right token and answers 200, uncached', async () => {
    const { app, store, lines } = setup();
    const response = await app.request(pingbackUrl({ token: SECRET, id: TASK_ID, tag: 'Q01|chatgpt|1' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(store?.recorded).toEqual([
      { taskId: TASK_ID, tag: 'Q01|chatgpt|1', receivedAt: '2026-12-14T09:30:00.123Z' },
    ]);
    expect(parsed(lines)).toEqual([
      {
        event: 'dataforseo_pingback',
        task_id: TASK_ID,
        tag: 'Q01|chatgpt|1',
        received_at: '2026-12-14T09:30:00.123Z',
        duplicate: false,
      },
    ]);
  });

  it('answers 401 and queues nothing for a wrong or missing token', async () => {
    const { app, store, lines } = setup();
    for (const token of [undefined, '', 'wrong', `${SECRET}x`, SECRET.slice(1)]) {
      const response = await app.request(pingbackUrl({ token, id: TASK_ID, tag: 'Q01|chatgpt|1' }));
      expect(response.status, String(token)).toBe(401);
    }
    expect(store?.recorded).toEqual([]);
    expect(parsed(lines).every((line) => line.event === 'dataforseo_pingback_rejected')).toBe(true);
  });

  it('answers 401 to every pingback while PINGBACK_SECRET is unset, even one with no token', async () => {
    const { app, store } = setup({ env: { APP_ENV: 'test' } });
    expect((await app.request(pingbackUrl({ id: TASK_ID }))).status).toBe(401);
    expect((await app.request(pingbackUrl({ token: '', id: TASK_ID }))).status).toBe(401);
    expect(store?.recorded).toEqual([]);
  });

  it('never writes the token to the log', async () => {
    const { app, lines } = setup();
    await app.request(pingbackUrl({ token: SECRET, id: TASK_ID, tag: 'x' }));
    await app.request(pingbackUrl({ token: `${SECRET}-wrong`, id: TASK_ID, tag: 'x' }));
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('answers 400 to a missing or malformed task id, or an over-long tag, and queues nothing', async () => {
    const { app, store } = setup();
    const bad = [
      pingbackUrl({ token: SECRET }),
      pingbackUrl({ token: SECRET, id: '' }),
      pingbackUrl({ token: SECRET, id: 'a:b' }),
      pingbackUrl({ token: SECRET, id: '../etc' }),
      pingbackUrl({ token: SECRET, id: 'x'.repeat(65) }),
      pingbackUrl({ token: SECRET, id: TASK_ID, tag: 'x'.repeat(MAX_TAG_LENGTH + 1) }),
    ];
    for (const url of bad) expect((await app.request(url)).status, url).toBe(400);
    expect(store?.recorded).toEqual([]);
  });

  it('accepts a missing tag and a tag of exactly 255 characters', async () => {
    const { app, store } = setup();
    expect((await app.request(pingbackUrl({ token: SECRET, id: 'task-a' }))).status).toBe(200);
    const longest = 'x'.repeat(MAX_TAG_LENGTH);
    expect((await app.request(pingbackUrl({ token: SECRET, id: 'task-b', tag: longest }))).status).toBe(200);
    expect(store?.recorded.map((pingback) => pingback.tag)).toEqual(['', longest]);
  });

  it('decodes the URL-encoded tag DataForSEO sends', async () => {
    const { app, store } = setup();
    const url = `/dataforseo/pingback?token=${SECRET}&id=${TASK_ID}&tag=Q01%7Cchatgpt%7C1`;
    expect((await app.request(url)).status).toBe(200);
    expect(store?.recorded[0]?.tag).toBe('Q01|chatgpt|1');
  });

  it('queues a repeated pingback for the same task once, answering 200 both times', async () => {
    const { app, store, lines } = setup();
    const url = pingbackUrl({ token: SECRET, id: TASK_ID, tag: 'Q01|chatgpt|1' });
    expect((await app.request(url)).status).toBe(200);
    expect((await app.request(url)).status).toBe(200);
    expect(store?.recorded).toHaveLength(1);
    expect(parsed(lines).map((line) => line.duplicate)).toEqual([false, true]);
  });

  it('answers 503 and reports the error when the queue fails, so DataForSEO records the failure', async () => {
    const store = new FakePingbackStore();
    store.failWith = new Error('redis down');
    const { app, deps, lines } = setup({ store });
    const response = await app.request(pingbackUrl({ token: SECRET, id: TASK_ID }));
    expect(response.status).toBe(503);
    expect(deps.reportError).toHaveBeenCalledWith(new Error('redis down'));
    expect(parsed(lines)).toEqual([
      { event: 'dataforseo_pingback_failed', task_id: TASK_ID, received_at: '2026-12-14T09:30:00.123Z' },
    ]);
  });

  it('answers 503 in time when the queue hangs, well inside DataForSEO 10 seconds', async () => {
    const store = new FakePingbackStore();
    store.hang = true;
    const { app, deps } = setup({ store });
    const response = await app.request(pingbackUrl({ token: SECRET, id: TASK_ID }));
    expect(response.status).toBe(503);
    expect(String(deps.reportError.mock.calls[0]?.[0])).toContain('did not answer within 50 ms');
  });

  it('answers 503 when there is no queue (REDIS_URL unset locally)', async () => {
    const { app, deps } = setup({ store: null });
    expect((await app.request(pingbackUrl({ token: SECRET, id: TASK_ID }))).status).toBe(503);
    expect(deps.reportError).toHaveBeenCalledTimes(1);
  });

  it('answers 404 to other methods on the pingback path', async () => {
    const { app, store } = setup();
    const response = await app.request(pingbackUrl({ token: SECRET, id: TASK_ID }), { method: 'POST' });
    expect(response.status).toBe(404);
    expect(store?.recorded).toEqual([]);
  });
});

describe('GET /debug/pingbacks (step 02 timing test)', () => {
  const withTestRoutes = { APP_ENV: 'test' as const, PINGBACK_SECRET: SECRET, TEST_ROUTES_TOKEN: TEST_TOKEN };
  const asTester = { headers: { 'x-test-token': TEST_TOKEN } };

  async function seeded() {
    const store = new FakePingbackStore();
    for (const [taskId, at] of [
      ['task-2', '2026-12-14T09:31:00.000Z'],
      ['task-1', '2026-12-14T09:30:00.000Z'],
      ['task-3', '2026-12-14T09:32:00.000Z'],
    ] as const) {
      await store.record({ taskId, tag: `${taskId}|chatgpt|1`, receivedAt: at });
    }
    return setup({ env: withTestRoutes, store });
  }

  it('does not exist while TEST_ROUTES_TOKEN is unset, or for a caller without it', async () => {
    const off = setup();
    expect((await off.app.request('/debug/pingbacks', asTester)).status).toBe(404);
    const on = await seeded();
    expect((await on.app.request('/debug/pingbacks')).status).toBe(404);
    expect((await on.app.request('/debug/pingbacks', { headers: { 'x-test-token': 'wrong' } })).status).toBe(
      404,
    );
  });

  it('does not accept the pingback secret in place of the test token', async () => {
    const { app } = await seeded();
    expect((await app.request('/debug/pingbacks', { headers: { 'x-test-token': SECRET } })).status).toBe(404);
  });

  it('lists task ids, tags and times, oldest first, and nothing else', async () => {
    const { app } = await seeded();
    const response = await app.request('/debug/pingbacks', asTester);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      pingbacks: [
        { task_id: 'task-1', tag: 'task-1|chatgpt|1', received_at: '2026-12-14T09:30:00.000Z' },
        { task_id: 'task-2', tag: 'task-2|chatgpt|1', received_at: '2026-12-14T09:31:00.000Z' },
        { task_id: 'task-3', tag: 'task-3|chatgpt|1', received_at: '2026-12-14T09:32:00.000Z' },
      ],
    });
  });

  it('lists only the pingbacks received at or after `since`', async () => {
    const { app } = await seeded();
    const response = await app.request('/debug/pingbacks?since=2026-12-14T09:31:00.000Z', asTester);
    const body = (await response.json()) as { pingbacks: Array<{ task_id: string }> };
    expect(body.pingbacks.map((pingback) => pingback.task_id)).toEqual(['task-2', 'task-3']);
  });

  it('answers 400 to an unreadable `since`', async () => {
    const { app } = await seeded();
    expect((await app.request('/debug/pingbacks?since=yesterday', asTester)).status).toBe(400);
  });

  it('answers 503 when there is no queue', async () => {
    const { app } = setup({ env: withTestRoutes, store: null });
    expect((await app.request('/debug/pingbacks', asTester)).status).toBe(503);
  });
});
