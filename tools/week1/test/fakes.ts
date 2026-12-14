import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ENGINES, type Engine } from '@cq/core';
import type { ApiTask } from '../src/api';
import { ENDPOINTS } from '../src/engines';
import type { Clock } from '../src/tasks';

export const tempDir = (): string => mkdtempSync(path.join(tmpdir(), 'cq-week1-'));

/** A clock that only moves when sleep() is called. */
export function fakeClock(
  start = new Date('2026-12-14T09:00:00.000Z'),
): Clock & { advance(ms: number): void } {
  let now = start.getTime();
  return {
    now: () => new Date(now),
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

/** A DataForSEO stand-in: task_post creates tasks; task_get answers from a script of status codes. */
export class FakeDataForSeo {
  readonly posted: Array<{ engine: Engine; bodies: Array<Readonly<Record<string, unknown>>> }> = [];
  readonly fetched: string[] = [];
  balanceValue: number | undefined = 50;
  /** Status codes per task id for successive task_get calls; the last one repeats. */
  readonly script = new Map<string, number[]>();
  /** Tags DataForSEO refuses at task_post, with this status. */
  readonly refuse = new Map<string, number>();
  private next = 1;

  balance(): Promise<number | undefined> {
    return Promise.resolve(this.balanceValue);
  }

  post(engine: Engine, bodies: readonly Readonly<Record<string, unknown>>[]): Promise<readonly ApiTask[]> {
    this.posted.push({ engine, bodies: [...bodies] });
    return Promise.resolve(
      bodies.map((body) => {
        const refused = this.refuse.get(String(body.tag));
        return {
          id: `task-${this.next++}`,
          status_code: refused ?? 20100,
          status_message: refused ? 'Refused.' : 'Task Created.',
          cost: refused ? 0 : 0.0012,
          data: { ...body },
        };
      }),
    );
  }

  get(engine: Engine, taskId: string): Promise<ApiTask> {
    this.fetched.push(taskId);
    const codes = this.script.get(taskId) ?? [20000];
    const code = codes.length > 1 ? (codes.shift() ?? 20000) : (codes[0] ?? 20000);
    if (code !== 20000)
      return Promise.resolve({ id: taskId, status_code: code, status_message: `status ${code}` });
    return Promise.resolve({
      id: taskId,
      status_code: 20000,
      status_message: 'Ok.',
      data: {
        se: engine,
        pingback_url: 'https://pingback.test/dataforseo/pingback?token=fakefakefakefake&id=$id',
      },
      result: [
        {
          markdown: `answer for ${taskId} naming Zoho CRM`,
          model: 'test-model',
          datetime: '2026-12-14 09:01:00 +00:00',
        },
      ],
    });
  }
}

/**
 * DataForSEO and the pingback receiver behind one fake `fetch`, sharing the fake clock. Each
 * posted task is ready `readyAfter(tag)` seconds after its post (undefined: never). If the
 * task has a pingback URL, its pingback reaches the receiver at that moment, unless
 * `lostPingbacks` names its tag. The receiver's clock runs `receiverAheadSeconds` ahead.
 */
export function fakeServices(
  clock: Clock,
  options: {
    readyAfter: (tag: string) => number | undefined;
    lostPingbacks?: ReadonlySet<string>;
    receiverAheadSeconds?: number;
    pingbackToken: string;
    testToken: string;
  },
) {
  const ahead = (options.receiverAheadSeconds ?? 0) * 1000;
  const tasks = new Map<string, { engine: Engine; body: Record<string, unknown>; readyAt?: number }>();
  const received: Array<{ task_id: string; tag: string; received_at: string; at: number }> = [];
  const calls: string[] = [];
  let next = 1;
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const engineOf = (pathname: string) =>
    ENGINES.find((engine) => pathname.startsWith(ENDPOINTS[engine].post.replace(/task_post$/, '')));

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const now = clock.now().getTime();
    calls.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
    if (url.origin === 'https://pingback.test') {
      if (url.pathname === '/dataforseo/pingback') {
        if (url.searchParams.get('token') !== options.pingbackToken)
          return json({ error: 'unauthorized' }, 401);
        const id = url.searchParams.get('id') ?? '';
        received.push({ task_id: id, tag: url.searchParams.get('tag') ?? '', received_at: '', at: now });
        return json({ ok: true });
      }
      if (url.pathname === '/debug/pingbacks') {
        const headers = new Headers(init?.headers);
        if (headers.get('x-test-token') !== options.testToken)
          return Promise.resolve(new Response('Not Found', { status: 404 }));
        const scheduled = [...tasks.entries()].flatMap(([id, task]) =>
          task.readyAt !== undefined &&
          task.readyAt <= now &&
          task.body.pingback_url !== undefined &&
          !options.lostPingbacks?.has(String(task.body.tag))
            ? [{ task_id: id, tag: String(task.body.tag), at: task.readyAt }]
            : [],
        );
        const pingbacks = [...received, ...scheduled].map((p) => ({
          task_id: p.task_id,
          tag: p.tag,
          received_at: new Date(p.at + ahead).toISOString(),
        }));
        return json({ pingbacks });
      }
    }
    if (url.pathname === '/v3/appendix/user_data') {
      return json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 10 } }] }] });
    }
    const engine = engineOf(url.pathname);
    if (!engine) return json({ status_code: 40400, status_message: 'Not Found.' }, 404);
    if (url.pathname === ENDPOINTS[engine].post) {
      const bodies = JSON.parse(init?.body as string) as Array<Record<string, unknown>>;
      return json({
        status_code: 20000,
        tasks: bodies.map((body) => {
          const id = `t-${next++}`;
          const after = options.readyAfter(String(body.tag));
          tasks.set(id, { engine, body, readyAt: after === undefined ? undefined : now + after * 1000 });
          return { id, status_code: 20100, status_message: 'Task Created.', cost: 0.0024, data: body };
        }),
      });
    }
    if (url.pathname === ENDPOINTS[engine].live) {
      const [body] = JSON.parse(init?.body as string) as Array<Record<string, unknown>>;
      return json({
        status_code: 20000,
        tasks: [
          {
            status_code: 20000,
            status_message: 'Ok.',
            cost: 0.004,
            data: body,
            result: [{ markdown: 'live' }],
          },
        ],
      });
    }
    const id = decodeURIComponent(url.pathname.split('/').at(-1) ?? '');
    const task = tasks.get(id);
    if (!task || task.readyAt === undefined || task.readyAt > now) {
      return json({
        status_code: 20000,
        tasks: [{ id, status_code: 40602, status_message: 'Task In Queue.' }],
      });
    }
    return json({
      status_code: 20000,
      tasks: [
        {
          id,
          status_code: 20000,
          status_message: 'Ok.',
          data: task.body,
          result: [{ markdown: `answer to ${String(task.body.keyword)}`, model: 'test-model' }],
        },
      ],
    });
  };
  return { fetch, tasks, received, calls };
}
