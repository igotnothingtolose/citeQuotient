import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DataForSeoClient, ENDPOINTS, type DfsTask } from '@cq/adapters';
import { ENGINES, type Engine } from '@cq/core';

// A stand-in for DataForSEO's API, answering from the stored real answers in fixtures/: nothing in
// these tests reaches DataForSEO or its Sandbox (CLAUDE.md, decision S02-01).

const RAW = new URL('../../../fixtures/dataforseo-2026-12-04/raw/', import.meta.url);

/** A stored real answer (prompt A01, run 1) as task_get returns it. */
export function fixtureTask(engine: Engine): DfsTask {
  return JSON.parse(readFileSync(new URL(`A01_${engine}_r1.json`, RAW), 'utf8')) as DfsTask;
}

/**
 * A finished task whose answer says `markdown` and cites `urls`, in the shape of the stored real one
 * for its engine. Null is a Google page without an AI Overview.
 */
export function answerTask(
  engine: Engine,
  id: string,
  body: Readonly<Record<string, unknown>>,
  markdown: string | null,
  urls: readonly string[] = [],
): DfsTask {
  const stored = fixtureTask(engine);
  const sources = urls.map((url) => ({ url, domain: new URL(url).hostname, title: null }));
  const google = engine === 'ai_overview' || engine === 'ai_mode';
  return {
    ...stored,
    id,
    data: { ...(stored.data ?? {}), ...body },
    result: [
      {
        keyword: body.keyword,
        location_code: body.location_code,
        language_code: body.language_code,
        datetime: '2026-12-18 10:03:00 +00:00',
        ...(google
          ? { items: markdown === null ? [] : [{ type: 'ai_overview', markdown, references: sources }] }
          : { model: engine === 'chatgpt' ? 'gpt-6' : '3.5 Flash-Lite', markdown, sources, items: [] }),
      },
    ],
  };
}

export interface FakeCall {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

type Body = Record<string, unknown>;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export class FakeDataForSeo {
  readonly calls: FakeCall[] = [];
  /** Every task posted, by the DataForSEO id it was given. */
  readonly posted = new Map<string, { readonly engine: Engine; readonly body: Body }>();
  /** What task_get returns, by DataForSEO id; a task not here is still queued (40602). */
  readonly results = new Map<string, DfsTask>();
  /** The answer to one task in a task_post call; by default created, at $0.0012. */
  postTask: (body: Body, engine: Engine) => DfsTask = (body) => ({
    id: randomUUID(),
    status_code: 20100,
    status_message: 'Task Created.',
    cost: 0.0012,
    data: body,
  });
  /** Replaces the whole task_post answer, such as a 40200 refusal or a lost connection. */
  postCall: ((engine: Engine) => Response | Promise<Response>) | null = null;
  /** The answer to one Live call (step 10): the task, a whole response, or an error that loses the answer. */
  liveTask: (body: Body, engine: Engine) => DfsTask | Response | Promise<DfsTask | Response> = (
    body,
    engine,
  ) => ({ ...fixtureTask(engine), id: randomUUID(), cost: 0.004, data: body });
  balance: number | null = 50;
  /** Failed pingbacks in the account's error log, per API section. */
  errorLog: Array<Body & { readonly api: string }> = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    this.calls.push({ method, path: url.pathname, body });

    for (const engine of ENGINES) {
      if (method === 'POST' && url.pathname === ENDPOINTS[engine].post) {
        if (this.postCall) return this.postCall(engine);
        const tasks = (body as Body[]).map((task) => {
          const answer = this.postTask(task, engine);
          if (typeof answer.id === 'string' && answer.status_code === 20100) {
            this.posted.set(answer.id, { engine, body: task });
          }
          return answer;
        });
        return json({ status_code: 20000, status_message: 'Ok.', cost: tasks.length * 0.0012, tasks });
      }
      if (method === 'POST' && url.pathname === ENDPOINTS[engine].live) {
        const [task] = body as Body[];
        const answer = await this.liveTask(task ?? {}, engine);
        if (answer instanceof Response) return answer;
        return json({ status_code: 20000, status_message: 'Ok.', cost: answer.cost ?? 0, tasks: [answer] });
      }
      const getPrefix = ENDPOINTS[engine].get('');
      if (method === 'GET' && url.pathname.startsWith(getPrefix)) {
        const id = decodeURIComponent(url.pathname.slice(getPrefix.length));
        const task = this.results.get(id) ?? { id, status_code: 40602, status_message: 'Task In Queue.' };
        return json({ status_code: 20000, status_message: 'Ok.', cost: 0, tasks: [task] });
      }
    }
    if (method === 'GET' && url.pathname === '/v3/appendix/user_data') {
      return json({
        status_code: 20000,
        tasks: [{ status_code: 20000, result: [{ money: { balance: this.balance } }] }],
      });
    }
    const errors = /^\/v3\/(ai_optimization|serp)\/errors$/.exec(url.pathname);
    if (method === 'POST' && errors) {
      const [request] = body as Array<{ offset: number; limit: number }>;
      const entries = this.errorLog.filter((entry) => entry.api === errors[1]);
      const page = entries.slice(request?.offset ?? 0, (request?.offset ?? 0) + (request?.limit ?? 1000));
      return json({
        status_code: 20000,
        tasks: [{ status_code: 20000, result_count: entries.length, result: page }],
      });
    }
    return json({ status_code: 40400, status_message: 'Not Found.' }, 404);
  };

  client(): DataForSeoClient {
    return new DataForSeoClient({
      login: 'login',
      password: 'password',
      fetch: this.fetch,
      sleep: () => Promise.resolve(),
    });
  }

  /**
   * Makes a posted task ready: task_get returns the stored real answer for its engine, as
   * DataForSEO would, with the task's own id and the data it was posted with (pingback URL included).
   */
  ready(providerTaskId: string, overrides: Partial<DfsTask> = {}): void {
    const posted = this.posted.get(providerTaskId);
    if (!posted) throw new Error(`no task ${providerTaskId} was posted`);
    const stored = fixtureTask(posted.engine);
    this.results.set(providerTaskId, {
      ...stored,
      id: providerTaskId,
      data: { ...(stored.data ?? {}), ...posted.body },
      ...overrides,
    });
  }

  postsTo(engine: Engine): FakeCall[] {
    return this.calls.filter((call) => call.method === 'POST' && call.path === ENDPOINTS[engine].post);
  }

  lives(): FakeCall[] {
    const paths = new Set(ENGINES.map((engine) => ENDPOINTS[engine].live));
    return this.calls.filter((call) => call.method === 'POST' && paths.has(call.path));
  }

  gets(): FakeCall[] {
    return this.calls.filter((call) => call.method === 'GET' && call.path.includes('/task_get/'));
  }
}
