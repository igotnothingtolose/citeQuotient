import { describe, expect, it, vi } from 'vitest';
import { createApp, type AppDeps } from '../src/app';
import { PrintError } from '../src/printer';

const TEST_TOKEN = 't'.repeat(40);
const TOKEN = 'r'.repeat(40);
const PATH = `/a/${'test-audit-report-token'.padEnd(43, '0')}`;
const PDF = new TextEncoder().encode('%PDF-1.4 six pages');

function appWith(env: AppDeps['env'] = { APP_ENV: 'test', RENDERER_TOKEN: TOKEN }) {
  const lines: string[] = [];
  const deps = {
    env,
    printer: { print: vi.fn((_path: string) => Promise.resolve(PDF)) },
    sendTestError: vi.fn(() => Promise.resolve({ eventId: 'event-1', delivered: true })),
    reportError: vi.fn(),
    log: (line: string) => void lines.push(line),
  };
  return { app: createApp(deps), deps, lines };
}

const ask = (body: unknown, token: string | null = TOKEN): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(token === null ? {} : { authorization: `Bearer ${token}` }),
  },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

describe('GET /health', () => {
  it('answers ok, uncached, and says nothing about configuration', async () => {
    const response = await appWith().app.request('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok', service: 'renderer' });
  });
});

describe('POST /pdf (step 10 section 4.5)', () => {
  it('gives the report at a path as a PDF, and logs how long it took, never the path', async () => {
    const { app, deps, lines } = appWith();
    const response = await app.request('/pdf', ask({ path: PATH }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PDF);
    expect(deps.printer.print).toHaveBeenCalledExactlyOnceWith(PATH);
    expect(lines.map((line) => JSON.parse(line) as object)).toEqual([
      { event: 'pdf_printed', ms: expect.any(Number) as number, bytes: PDF.byteLength },
    ]);
  });

  it('refuses a caller without the token, and everybody while none is set', async () => {
    const { app, deps } = appWith();
    for (const token of [null, 'wrong-token', TEST_TOKEN])
      expect((await app.request('/pdf', ask({ path: PATH }, token))).status).toBe(401);
    const open = appWith({ APP_ENV: 'development' });
    expect((await open.app.request('/pdf', ask({ path: PATH }, 'undefined'))).status).toBe(401);
    expect((await open.app.request('/pdf', ask({ path: PATH }, null))).status).toBe(401);
    expect(deps.printer.print).not.toHaveBeenCalled();
    expect(open.deps.printer.print).not.toHaveBeenCalled();
  });

  it('prints a report’s own path only', async () => {
    const { app, deps } = appWith();
    const others = [
      'not json',
      '[]',
      'null',
      {},
      { path: 7 },
      { path: '/' },
      { path: '/w/abc' },
      { path: `${PATH}/pdf` },
      { path: `${PATH}?x=1` },
      { path: `/a/../${PATH}` },
      { path: `https://example.com${PATH}` },
      { path: `//example.com${PATH}` },
      { path: `${PATH}\n` },
    ];
    for (const body of others)
      expect((await app.request('/pdf', ask(body))).status, JSON.stringify(body)).toBe(400);
    expect(deps.printer.print).not.toHaveBeenCalled();
  });

  it('says why a print failed, and reports only a broken browser', async () => {
    const { app, deps, lines } = appWith();
    const failures = [
      new PrintError('page', 'the page answered HTTP 401'),
      new PrintError('late', 'not printed within 30 seconds'),
      new PrintError('browser', 'the browser failed', { cause: new Error('closed') }),
    ];
    const answers = [];
    for (const failure of failures) {
      deps.printer.print.mockRejectedValueOnce(failure);
      const response = await app.request('/pdf', ask({ path: PATH }));
      answers.push([response.status, await response.json()]);
    }
    expect(answers).toEqual([
      [502, { error: 'page', reason: 'the page answered HTTP 401' }],
      [504, { error: 'late', reason: 'not printed within 30 seconds' }],
      [500, { error: 'browser', reason: 'the browser failed' }],
    ]);
    expect(deps.reportError.mock.calls).toEqual([[failures[2]]]);
    expect(lines).toHaveLength(3);
    expect(lines.join()).not.toContain(PATH);
  });

  it('reports an unexpected error and answers 500 without details', async () => {
    const { app, deps } = appWith();
    deps.printer.print.mockRejectedValueOnce(new Error(`boom at ${PATH}`));
    const response = await app.request('/pdf', ask({ path: PATH }));
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal Server Error');
    expect(deps.reportError).toHaveBeenCalledOnce();
  });
});

describe('POST /debug/sentry-test', () => {
  const post = (token?: string): RequestInit => ({
    method: 'POST',
    headers: token === undefined ? {} : { 'x-test-token': token },
  });

  it('exists only for whoever holds TEST_ROUTES_TOKEN', async () => {
    const closed = appWith();
    expect((await closed.app.request('/debug/sentry-test', post(TEST_TOKEN))).status).toBe(404);
    const { app, deps } = appWith({ APP_ENV: 'test', TEST_ROUTES_TOKEN: TEST_TOKEN });
    expect((await app.request('/debug/sentry-test', post())).status).toBe(404);
    expect((await app.request('/debug/sentry-test', post('wrong-token'))).status).toBe(404);
    expect(deps.sendTestError).not.toHaveBeenCalled();
    const response = await app.request('/debug/sentry-test', post(TEST_TOKEN));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ eventId: 'event-1', delivered: true });
  });
});

describe('everything else', () => {
  it('answers 404', async () => {
    const { app } = appWith();
    expect((await app.request('/')).status).toBe(404);
    expect((await app.request('/pdf')).status).toBe(404);
  });
});
