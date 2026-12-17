import { describe, expect, it } from 'vitest';
import {
  adapterFor,
  DataForSeoClient,
  DataForSeoError,
  dfsTime,
  formatMicros,
  isDataForSeoImage,
  isoFromDfsTime,
  microsFromDollars,
  providerLanguageCode,
  screenshotImageUrl,
  statusAction,
  type AnswerRequest,
} from '../src';

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
  readonly authorization: string | null;
}

/** A fake fetch that answers from a list and records every call. */
function fakeFetch(answers: Array<Response | Error>) {
  const calls: Call[] = [];
  const fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    const next = answers.shift();
    if (!next) return Promise.reject(new Error('no more answers'));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const noSleep = async () => {};
const client = (fetch: typeof globalThis.fetch) =>
  new DataForSeoClient({
    login: 'login@example.com',
    password: 'not-a-real-password',
    fetch,
    sleep: noSleep,
  });

const request: AnswerRequest = {
  engine: 'ai_overview',
  prompt_text: ' best crm in india ',
  location_code: 2356,
  language_code: 'en',
  device: 'desktop',
};

describe('task bodies (section 4.1, 4.3)', () => {
  it('builds each engine task as run_test.py posted it', () => {
    const options = {
      queue: 'standard' as const,
      tag: 'tag',
      pingbackUrl: 'https://pingback.example/p?id=$id&tag=$tag',
    };
    expect(adapterFor('dataforseo', 'chatgpt').taskBody({ ...request, engine: 'chatgpt' }, options)).toEqual({
      keyword: 'best crm in india',
      location_code: 2356,
      language_code: 'en',
      force_web_search: true,
      priority: 1,
      tag: 'tag',
      pingback_url: 'https://pingback.example/p?id=$id&tag=$tag',
    });
    expect(
      adapterFor('dataforseo', 'gemini').taskBody({ ...request, engine: 'gemini' }, options),
    ).not.toHaveProperty('force_web_search');
    expect(adapterFor('dataforseo', 'ai_overview').taskBody(request, options)).toMatchObject({
      load_async_ai_overview: true,
      depth: 10,
      device: 'desktop',
      priority: 1,
    });
    expect(
      adapterFor('dataforseo', 'ai_mode').taskBody({ ...request, engine: 'ai_mode' }, options),
    ).toMatchObject({
      device: 'desktop',
    });
  });

  it('uses priority 2 for audits and no pingback or priority on Live', () => {
    const adapter = adapterFor('dataforseo', 'ai_overview');
    expect(adapter.taskBody(request, { queue: 'priority', pingbackUrl: 'x' })).toMatchObject({ priority: 2 });
    const live = adapter.taskBody(request, { queue: 'live', pingbackUrl: 'x', tag: 't' });
    expect(live).not.toHaveProperty('priority');
    expect(live).not.toHaveProperty('pingback_url');
    expect(live).toHaveProperty('tag', 't');
  });

  it('refuses a tag over 255 characters and a request for another engine', () => {
    const adapter = adapterFor('dataforseo', 'ai_overview');
    expect(() => adapter.taskBody(request, { queue: 'standard', tag: 'x'.repeat(256) })).toThrow(RangeError);
    expect(() => adapter.taskBody({ ...request, engine: 'gemini' }, { queue: 'standard' })).toThrow();
  });

  it('sends Hindi and Hinglish prompts with en until decision D13', () => {
    expect(providerLanguageCode('en')).toBe('en');
    expect(providerLanguageCode('hi')).toBe('en');
    expect(providerLanguageCode('hinglish')).toBe('en');
  });
});

describe('status codes (section 4.5)', () => {
  it('maps every specified code to its action', () => {
    expect(statusAction(20000)).toBe('continue');
    expect(statusAction(20100)).toBe('continue');
    expect(statusAction(40601)).toBe('wait');
    expect(statusAction(40602)).toBe('wait');
    expect(statusAction(40101)).toBe('retry_once');
    expect(statusAction(40102)).toBe('no_answer');
    expect(statusAction(40205)).toBe('back_off');
    expect(statusAction(40200)).toBe('pause');
    expect(statusAction(40210)).toBe('pause');
    expect(statusAction(40207)).toBe('ip_blocked');
    expect(statusAction(40501)).toBe('fail');
    expect(statusAction(undefined)).toBe('fail');
  });

  it('stores 40102 as "no answer" and other failures as errors', () => {
    const adapter = adapterFor('dataforseo', 'chatgpt');
    const base = { id: 'x', data: { keyword: 'q', location_code: 2356, language_code: 'en' }, result: null };
    expect(
      adapter.parse({ ...base, status_code: 40102, status_message: 'No Search Results.' }),
    ).toMatchObject({
      status: 'no_answer',
      status_code: 40102,
      markdown: '',
      citations: [],
      prompt_text: 'q',
    });
    expect(adapter.parse({ ...base, status_code: 40101 }).status).toBe('error');
    expect(adapterFor('dataforseo', 'ai_overview').parse({ ...base, status_code: 40102 }).status).toBe(
      'no_answer',
    );
  });

  it('treats an empty answer as "no answer" and a Google page without an overview as "no AI Overview"', () => {
    const ok = { id: 'x', status_code: 20000 };
    expect(adapterFor('dataforseo', 'gemini').parse({ ...ok, result: [{ markdown: '  ' }] }).status).toBe(
      'no_answer',
    );
    expect(
      adapterFor('dataforseo', 'ai_overview').parse({ ...ok, result: [{ items: [{ type: 'organic' }] }] })
        .status,
    ).toBe('no_ai_overview');
    expect(adapterFor('dataforseo', 'ai_mode').parse({ ...ok, result: [{ items: [] }] }).status).toBe(
      'no_answer',
    );
  });
});

describe('DataForSeoClient', () => {
  it('posts up to 100 tasks once, with basic auth', async () => {
    const { fetch, calls } = fakeFetch([
      json({ status_code: 20000, tasks: [{ id: 'a', status_code: 20100 }] }),
    ]);
    const tasks = await client(fetch).postTasks('chatgpt', [{ keyword: 'q' }]);
    expect(tasks).toEqual([{ id: 'a', status_code: 20100 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: 'https://api.dataforseo.com/v3/ai_optimization/chat_gpt/llm_scraper/task_post',
      method: 'POST',
      body: [{ keyword: 'q' }],
    });
    expect(calls[0]?.authorization).toBe(
      `Basic ${Buffer.from('login@example.com:not-a-real-password').toString('base64')}`,
    );
    await expect(
      client(fetch).postTasks(
        'chatgpt',
        Array.from({ length: 101 }, () => ({})),
      ),
    ).rejects.toThrow(RangeError);
    expect(await client(fetch).postTasks('chatgpt', [])).toEqual([]);
  });

  it('never re-sends a task_post whose answer was lost, and says the outcome is unknown', async () => {
    const { fetch, calls } = fakeFetch([new TypeError('socket hang up')]);
    const error = await client(fetch)
      .postTasks('gemini', [{ keyword: 'q' }])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DataForSeoError);
    expect((error as DataForSeoError).outcomeUnknown).toBe(true);
    expect(calls).toHaveLength(1);

    const server = fakeFetch([json({}, 502)]);
    const failed = await client(server.fetch)
      .postTasks('gemini', [{ keyword: 'q' }])
      .catch((e: unknown) => e);
    expect((failed as DataForSeoError).outcomeUnknown).toBe(true);
    expect(server.calls).toHaveLength(1);
  });

  it('retries reads on server errors and rate limits', async () => {
    const { fetch, calls } = fakeFetch([
      json({}, 500),
      json({}, 429),
      json({ status_code: 20000, tasks: [{ id: 't', status_code: 40602 }] }),
    ]);
    const task = await client(fetch).getTask('ai_mode', 't');
    expect(task.status_code).toBe(40602);
    expect(calls.map((c) => c.url)).toEqual(
      Array(3).fill('https://api.dataforseo.com/v3/serp/google/ai_mode/task_get/advanced/t'),
    );
  });

  it('stops at a refused login without echoing anything', async () => {
    const { fetch } = fakeFetch([new Response('{"password":"leaked?"}', { status: 401 })]);
    const error = (await client(fetch)
      .getTask('chatgpt', 't')
      .catch((e: unknown) => e)) as Error;
    expect(error.message).toBe('DataForSEO refused the login (HTTP 401).');
    expect(error.message).not.toContain('not-a-real-password');
  });

  it('keeps the body out of the error when an answer is not JSON (SP-33)', async () => {
    // V8 quotes about ten characters either side of a JSON fault, and Sentry sends an error's cause.
    const body = '{"tasks":[{"result":[{"markdown":The best marketing agency in Noida is Acme Digital"}]}]}';
    const { fetch } = fakeFetch([new Response(body, { status: 200 })]);
    const error = (await client(fetch)
      .getTask('chatgpt', 't')
      .catch((e: unknown) => e)) as DataForSeoError;
    expect(error).toBeInstanceOf(DataForSeoError);
    expect(error.message).toBe(
      'DataForSEO sent an unreadable answer to GET /v3/ai_optimization/chat_gpt/llm_scraper/task_get/advanced/t (SyntaxError)',
    );
    expect(error.cause).toBeUndefined();
    expect(JSON.stringify({ message: error.message, cause: error.cause })).not.toMatch(/best|Acme|markdown/);

    const posted = await client(fakeFetch([new Response('<!DOCTYPE html>', { status: 200 })]).fetch)
      .postTasks('gemini', [{ keyword: 'q' }])
      .catch((e: unknown) => e);
    expect((posted as DataForSeoError).outcomeUnknown).toBe(true);
  });

  it('reports the status code of a refused call, so the submit worker can pause or back off', async () => {
    const refusedPost = async (answer: Response) =>
      (await client(fakeFetch([answer]).fetch)
        .postTasks('chatgpt', [{ keyword: 'q' }])
        .catch((e: unknown) => e)) as DataForSeoError;
    // Balance too low, as a whole-call status in an HTTP 200 answer and as HTTP 402.
    expect(
      (await refusedPost(json({ status_code: 40200, status_message: 'Payment Required.' }))).statusCode,
    ).toBe(40200);
    const payment = await refusedPost(
      json({ status_code: 40210, status_message: 'Insufficient funds.' }, 402),
    );
    expect(payment).toMatchObject({ httpStatus: 402, statusCode: 40210, outcomeUnknown: false });
    // An IP outside the allow-list, which DataForSEO answers with HTTP 403.
    const ip = await refusedPost(json({ status_code: 40207, status_message: 'Access denied.' }, 403));
    expect(ip).toMatchObject({ httpStatus: 403, statusCode: 40207 });
    expect(ip.message).toBe("DataForSEO refused this server's IP address (40207, HTTP 403).");
    // A refused login says nothing more than its HTTP status.
    const login = await refusedPost(new Response('not json', { status: 401 }));
    expect(login).toMatchObject({ httpStatus: 401, statusCode: undefined });
  });

  it('reads the balance in millionths of a dollar', async () => {
    const { fetch, calls } = fakeFetch([
      json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 49.8932 } }] }] }),
    ]);
    expect(await client(fetch).balanceMicros()).toBe(49_893_200);
    expect(calls[0]?.url).toBe('https://api.dataforseo.com/v3/appendix/user_data');
  });

  it('reads failed pingbacks from the error log of one API section', async () => {
    const { fetch, calls } = fakeFetch([
      json({
        status_code: 20000,
        tasks: [
          {
            status_code: 20000,
            result_count: 2,
            result: [
              {
                id: '12041753-aaaa',
                datetime: '2026-12-15 09:00:00 +00:00',
                function: 'pingback_url',
                http_code: 503,
              },
              { nothing: true },
            ],
          },
        ],
      }),
    ]);
    const log = await client(fetch).failedPingbacks('serp', {
      from: new Date('2026-12-14T09:00:00Z'),
      to: new Date('2026-12-15T09:30:00Z'),
    });
    expect(log.entries).toEqual([
      expect.objectContaining({ id: '12041753-aaaa', http_code: 503, function: 'pingback_url' }),
    ]);
    expect(log.total).toBe(2);
    expect(calls[0]).toMatchObject({
      url: 'https://api.dataforseo.com/v3/serp/errors',
      method: 'POST',
      body: [
        {
          limit: 1000,
          offset: 0,
          filtered_function: 'pingback_url',
          datetime_from: '2026-12-14 09:00:00 +00:00',
          datetime_to: '2026-12-15 09:30:00 +00:00',
        },
      ],
    });
  });

  it('asks Content Parsing for markdown, with JavaScript only when told to', async () => {
    const { fetch, calls } = fakeFetch([
      json({ status_code: 20000, tasks: [{ status_code: 20000, cost: 0.00015 }] }),
    ]);
    const task = await client(fetch).contentParsing({
      url: 'https://example.com/',
      enableJavascript: false,
      userAgent: 'Bot',
    });
    expect(task.cost).toBe(0.00015);
    expect(calls[0]).toMatchObject({
      url: 'https://api.dataforseo.com/v3/on_page/content_parsing/live',
      body: [
        {
          url: 'https://example.com/',
          markdown_view: true,
          enable_javascript: false,
          custom_user_agent: 'Bot',
        },
      ],
    });
  });

  it('asks for a screenshot of a SERP task once, by its id, and reads the image link (step 09)', async () => {
    // DataForSEO's documented example answer for /v3/serp/screenshot.
    const answer = {
      status_code: 20000,
      cost: 0.004,
      tasks: [
        {
          id: '06211235-0696-0139-1000-36727fbd3c90',
          status_code: 20000,
          status_message: 'Ok.',
          cost: 0.004,
          result_count: 1,
          path: ['v3', 'serp', 'screenshot'],
          result: [
            { items_count: 1, items: [{ image: 'https://api.dataforseo.com/cdn/s/66fd833b-12ba-4e78' }] },
          ],
        },
      ],
    };
    const { fetch, calls } = fakeFetch([json(answer)]);
    const task = await client(fetch).screenshot('12041755-1535-0603-0000-8b1d2c1d5fd2');
    expect(calls).toEqual([
      {
        url: 'https://api.dataforseo.com/v3/serp/screenshot',
        method: 'POST',
        body: [{ task_id: '12041755-1535-0603-0000-8b1d2c1d5fd2' }],
        authorization: expect.stringMatching(/^Basic /) as string,
      },
    ]);
    expect(task.cost).toBe(0.004);
    expect(screenshotImageUrl(task)).toBe('https://api.dataforseo.com/cdn/s/66fd833b-12ba-4e78');
    expect(screenshotImageUrl({ status_code: 40400, result: null })).toBeNull();
    expect(screenshotImageUrl({ status_code: 20000, result: [{ items: [] }] })).toBeNull();
    expect(screenshotImageUrl({ status_code: 20000, result: [{ items: [{ image: 42 }] }] })).toBeNull();

    // Each request is charged: a lost answer is never sent again blindly.
    const lost = fakeFetch([new Error('socket hang up'), json(answer)]);
    const error = await client(lost.fetch)
      .screenshot('12041755-1535-0603-0000-8b1d2c1d5fd2')
      .catch((caught: unknown) => caught);
    expect((error as DataForSeoError).outcomeUnknown).toBe(true);
    expect(lost.calls).toHaveLength(1);
  });

  it('reads screenshots only from DataForSEO’s own storage, over HTTPS', () => {
    expect(isDataForSeoImage('https://api.dataforseo.com/cdn/s/66fd833b')).toBe(true);
    expect(isDataForSeoImage('https://cdn.dataforseo.com/s/1.png')).toBe(true);
    for (const address of [
      'http://api.dataforseo.com/cdn/s/1',
      'https://dataforseo.com.example.net/s/1',
      'https://evil-dataforseo.com/s/1',
      'https://api.dataforseo.com:8443/s/1',
      'https://user:pass@api.dataforseo.com/s/1',
      'https://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'not a url',
    ])
      expect(isDataForSeoImage(address), address).toBe(false);
  });

  it('uses the Sandbox host only when asked', () => {
    const { fetch } = fakeFetch([]);
    expect(new DataForSeoClient({ login: 'a', password: 'b', fetch, sandbox: true }).base).toBe(
      'https://sandbox.dataforseo.com',
    );
    expect(() => new DataForSeoClient({ login: '', password: 'b', fetch })).toThrow(DataForSeoError);
  });
});

describe('times and money', () => {
  it("converts DataForSEO's times both ways", () => {
    expect(dfsTime(new Date('2026-12-04T17:55:04.123Z'))).toBe('2026-12-04 17:55:04 +00:00');
    expect(isoFromDfsTime('2026-12-04 17:55:04 +00:00')).toBe('2026-12-04T17:55:04.000Z');
    expect(isoFromDfsTime('2026-12-04 23:25:04 +05:30')).toBe('2026-12-04T17:55:04.000Z');
    expect(isoFromDfsTime('yesterday')).toBeNull();
    expect(isoFromDfsTime(null)).toBeNull();
  });

  it('keeps costs exact in millionths of a dollar', () => {
    expect(microsFromDollars(0.0012)).toBe(1200);
    expect(microsFromDollars(0.00015)).toBe(150);
    expect(microsFromDollars(0.1 + 0.2)).toBe(300_000);
    expect(microsFromDollars(-1)).toBe(0);
    expect(microsFromDollars('0.0012')).toBe(0);
    expect(formatMicros(1200)).toBe('$0.0012');
    expect(formatMicros(108_000)).toBe('$0.108');
    expect(formatMicros(2_500_000)).toBe('$2.50');
    expect(formatMicros(0)).toBe('$0.00');
  });
});
