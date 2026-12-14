import { describe, expect, it, vi } from 'vitest';
import { ApiError, DataForSeoApi, LIVE_API, SANDBOX_API } from '../src/api';

const LOGIN = 'founder@example.test';
const PASSWORD = 'not-a-real-password-123';

function fakeFetch(...responses: Array<() => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      init: init ?? {},
    });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    return Promise.resolve(next ? next() : new Response('{}'));
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status });
const noSleep = (_ms: number) => Promise.resolve();

describe('DataForSeoApi', () => {
  it('signs in with basic auth on the live or Sandbox host', async () => {
    const { fetch, calls } = fakeFetch(json({ status_code: 20000, tasks: [{ status_code: 20000 }] }));
    const live = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch });
    await live.get('chatgpt', 'abc');
    expect(calls[0]?.url).toBe(`${LIVE_API}/v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/abc`);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${LOGIN}:${PASSWORD}`).toString('base64')}`);

    const sandbox = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: true, fetch });
    await sandbox.get('gemini', 'abc');
    expect(calls[1]?.url.startsWith(SANDBOX_API)).toBe(true);
  });

  it('refuses to start without credentials, naming the variables only', () => {
    expect(() => DataForSeoApi.fromEnv({}, false, fetch)).toThrow(/DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD/);
    expect(() => DataForSeoApi.fromEnv({ DATAFORSEO_LOGIN: LOGIN }, false, fetch)).toThrow(ApiError);
  });

  it('stops at a refused login without echoing the answer or the password', async () => {
    const { fetch } = fakeFetch(() => new Response(`{"echo":"${PASSWORD}"}`, { status: 401 }));
    const api = new DataForSeoApi({
      login: LOGIN,
      password: PASSWORD,
      sandbox: false,
      fetch,
      sleep: noSleep,
    });
    const error = await api.post('chatgpt', [{}]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(String((error as Error).message)).toMatch(/refused the login \(HTTP 401\)/);
    expect(String((error as Error).message)).not.toContain(PASSWORD);
  });

  it('retries server errors and network failures, then succeeds', async () => {
    const { fetch, calls } = fakeFetch(
      () => new Response('', { status: 502 }),
      () => {
        throw new TypeError('fetch failed');
      },
      json({ status_code: 20000, tasks: [{ status_code: 20000, id: 'x' }] }),
    );
    const sleep = vi.fn(noSleep);
    const api = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch, sleep });
    await expect(api.get('ai_mode', 'x')).resolves.toMatchObject({ id: 'x' });
    expect(calls).toHaveLength(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([3000, 6000]);
  });

  it('never re-sends a task_post whose answer was lost, since it may have created the tasks', async () => {
    const { fetch, calls } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    const api = new DataForSeoApi({
      login: LOGIN,
      password: PASSWORD,
      sandbox: false,
      fetch,
      sleep: noSleep,
    });
    await expect(api.post('chatgpt', [{}])).rejects.toThrow(/may or may not have gone through/);
    expect(calls).toHaveLength(1);
  });

  it('gives up after 3 attempts', async () => {
    const { fetch, calls } = fakeFetch(() => new Response('', { status: 503 }));
    const api = new DataForSeoApi({
      login: LOGIN,
      password: PASSWORD,
      sandbox: false,
      fetch,
      sleep: noSleep,
    });
    await expect(api.get('ai_mode', 'x')).rejects.toThrow(/failed after 3 attempts/);
    expect(calls).toHaveLength(3);
  });

  it('posts up to 100 bodies to the engine endpoint and returns the tasks', async () => {
    const { fetch, calls } = fakeFetch(
      json({ status_code: 20000, tasks: [{ id: 'a', status_code: 20100 }] }),
    );
    const api = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch });
    await expect(api.post('ai_overview', [{ keyword: 'k' }])).resolves.toEqual([
      { id: 'a', status_code: 20100 },
    ]);
    expect(calls[0]?.url).toBe(`${LIVE_API}/v3/serp/google/organic/task_post`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual([{ keyword: 'k' }]);
  });

  it('throws when DataForSEO refuses the whole post', async () => {
    const { fetch } = fakeFetch(json({ status_code: 40200, status_message: 'Payment Required.' }));
    const api = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch });
    await expect(api.post('gemini', [{}])).rejects.toThrow(/40200 Payment Required/);
  });

  it('reads the balance, or reports it as unknown', async () => {
    const ok = fakeFetch(json({ tasks: [{ result: [{ money: { balance: 0.5 } }] }] }));
    const api = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch: ok.fetch });
    await expect(api.balance()).resolves.toBe(0.5);
    expect(ok.calls[0]?.url).toBe(`${LIVE_API}/v3/appendix/user_data`);
    const odd = fakeFetch(json({ tasks: [] }));
    const unknown = new DataForSeoApi({ login: LOGIN, password: PASSWORD, sandbox: false, fetch: odd.fetch });
    await expect(unknown.balance()).resolves.toBeUndefined();
  });
});

describe('the test set-up', () => {
  it('blocks the real network, so no test can reach DataForSEO', () => {
    expect(() => fetch(`${LIVE_API}/v3/appendix/user_data`)).toThrow(/network access is disabled in tests/);
  });
});
