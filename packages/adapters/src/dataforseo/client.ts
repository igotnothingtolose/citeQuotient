import type { Engine } from '@cq/core';
import { ENDPOINTS, type ErrorLogApi } from './engines';

/**
 * The DataForSEO client the workers use, ported from `run_test.py`'s `Api` by way of step 02's
 * `tools/week1` (WK-07). Credentials come from the caller; they are never logged or put in an
 * error message. Every test passes a fake `fetch`: nothing in this repository calls the live API
 * or the Sandbox on its own (CLAUDE.md, decision S02-01).
 */

export const LIVE_API = 'https://api.dataforseo.com';
export const SANDBOX_API = 'https://sandbox.dataforseo.com';

/** One task in a DataForSEO response: the raw shape the adapters read. */
export interface DfsTask {
  readonly id?: string;
  readonly status_code?: number;
  readonly status_message?: string;
  readonly cost?: number;
  readonly result_count?: number;
  readonly path?: readonly string[];
  readonly data?: Readonly<Record<string, unknown>>;
  readonly result?: readonly unknown[] | null;
  readonly [key: string]: unknown;
}

export interface DfsResponse {
  readonly status_code?: number;
  readonly status_message?: string;
  readonly cost?: number;
  readonly tasks?: readonly DfsTask[];
}

export interface ClientOptions {
  readonly login: string;
  readonly password: string;
  /** The free Sandbox, which returns dummy data and charges nothing; founders run it (S02-01). */
  readonly sandbox?: boolean;
  readonly fetch: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  /** ChatGPT and Gemini Live calls can take up to 120 seconds. */
  readonly timeoutMs?: number;
  readonly attempts?: number;
}

/** A call DataForSEO refused or that never completed; the message never holds credentials. */
export class DataForSeoError extends Error {
  /** HTTP status, when DataForSEO answered at all. */
  readonly httpStatus: number | undefined;
  /**
   * DataForSEO's own status code for the whole call, when its answer carried one: 40200 or 40210
   * (balance too low), 40207 (IP not allowed) and 40205 (hourly duplicate limit) decide what the
   * submit worker does next (section 4.5).
   */
  readonly statusCode: number | undefined;
  /** True when a task_post may have reached DataForSEO even though no answer came back. */
  readonly outcomeUnknown: boolean;

  constructor(
    message: string,
    options: { cause?: unknown; httpStatus?: number; statusCode?: number; outcomeUnknown?: boolean } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'DataForSeoError';
    this.httpStatus = options.httpStatus;
    this.statusCode = options.statusCode;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

/** DataForSEO's status code from an error answer's body, if it has one; nothing else is read. */
async function statusCodeOf(response: Response): Promise<number | undefined> {
  try {
    const body = (await response.json()) as { status_code?: unknown };
    return typeof body.status_code === 'number' ? body.status_code : undefined;
  } catch {
    return undefined;
  }
}

/** One failed pingback in the account's error log (`POST /v3/{api}/errors`). */
export interface ErrorLogEntry {
  /** DataForSEO's task id. */
  readonly id: string;
  readonly datetime: string | null;
  readonly function: string | null;
  readonly error_code: number | null;
  readonly error_message: string | null;
  readonly http_url: string | null;
  readonly http_code: number | null;
}

export interface ContentParsingRequest {
  readonly url: string;
  /** Renders the page in a browser first: about ten times the price ($0.0015 a page). */
  readonly enableJavascript: boolean;
  readonly userAgent?: string;
}

/** "2026-12-04 17:55:04 +00:00", the time format DataForSEO reads and writes. */
export function dfsTime(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace('T', ' ')} +00:00`;
}

/** An ISO time in UTC from DataForSEO's "2026-12-04 17:55:04 +00:00"; null if unreadable. */
export function isoFromDfsTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2}):?(\d{2})$/.exec(value.trim());
  const at = match ? new Date(`${match[1]}T${match[2]}${match[3]}:${match[4]}`) : new Date(Number.NaN);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export class DataForSeoClient {
  readonly base: string;
  private readonly authorization: string;
  private readonly options: ClientOptions;

  constructor(options: ClientOptions) {
    if (!options.login || !options.password) {
      throw new DataForSeoError('DataForSEO needs DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD.');
    }
    this.options = options;
    this.base = options.sandbox ? SANDBOX_API : LIVE_API;
    this.authorization = `Basic ${Buffer.from(`${options.login}:${options.password}`).toString('base64')}`;
  }

  /**
   * One API call, retried up to 3 times on server errors and rate limits, and on network errors
   * unless `retryNetworkErrors` is false: a task_post whose answer is lost may still have created
   * (and charged for) its tasks, so it is never sent again blindly.
   */
  async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    { retryNetworkErrors = true }: { readonly retryNetworkErrors?: boolean } = {},
  ): Promise<DfsResponse> {
    const { attempts = 3, timeoutMs = 130_000 } = this.options;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let response: Response;
      try {
        response = await this.options.fetch(this.base + path, {
          method,
          headers: { Authorization: this.authorization, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (!retryNetworkErrors) {
          throw new DataForSeoError(
            `No answer from DataForSEO to ${method} ${path}, so it may or may not have gone through.`,
            { cause: error, outcomeUnknown: true },
          );
        }
        lastError = error;
        if (attempt < attempts) await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        // Only the status code is read from the body, never echoed: nothing about the credentials
        // reaches a log. 40207 means the calling IP is not on the account's allow-list.
        const statusCode = await statusCodeOf(response);
        throw new DataForSeoError(
          statusCode === 40207
            ? `DataForSEO refused this server's IP address (40207, HTTP ${response.status}).`
            : `DataForSEO refused the login (HTTP ${response.status}).`,
          { httpStatus: response.status, statusCode },
        );
      }
      if (response.status >= 500 || response.status === 429) {
        lastError = new DataForSeoError(`HTTP ${response.status} on ${path}`, {
          httpStatus: response.status,
        });
        if (!retryNetworkErrors && response.status >= 500) {
          // A 5xx on task_post can still have created tasks; the pipeline reconciles by tag.
          throw new DataForSeoError(
            `HTTP ${response.status} on ${method} ${path}; it may have gone through.`,
            {
              httpStatus: response.status,
              outcomeUnknown: true,
            },
          );
        }
        if (attempt < attempts) await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        const statusCode = await statusCodeOf(response);
        throw new DataForSeoError(
          `HTTP ${response.status}${statusCode === undefined ? '' : ` (${statusCode})`} on ${method} ${path}`,
          { httpStatus: response.status, statusCode },
        );
      }
      try {
        return (await response.json()) as DfsResponse;
      } catch (error) {
        // Only the parser's error name goes on, never its message or the error itself: V8 quotes
        // the characters around the fault, which can be answer text, and Sentry reports an
        // error's cause too (SP-33: Sentry is a third party).
        const kind = error instanceof Error ? error.name : 'unknown error';
        throw new DataForSeoError(`DataForSEO sent an unreadable answer to ${method} ${path} (${kind})`, {
          outcomeUnknown: method === 'POST',
        });
      }
    }
    throw new DataForSeoError(`${method} ${path} failed after ${attempts} attempts`, { cause: lastError });
  }

  /**
   * Posts up to 100 tasks for one engine (SP-10) and returns one entry per task, in order. The
   * call is never retried: the unique key and the tag recover the outcome instead.
   */
  async postTasks(
    engine: Engine,
    bodies: readonly Readonly<Record<string, unknown>>[],
  ): Promise<readonly DfsTask[]> {
    if (bodies.length === 0) return [];
    if (bodies.length > 100) throw new RangeError('DataForSEO accepts at most 100 tasks per call');
    const response = await this.call('POST', ENDPOINTS[engine].post, bodies, { retryNetworkErrors: false });
    if (response.status_code !== 20000) {
      throw new DataForSeoError(
        `task_post for ${engine} refused: ${response.status_code ?? 'no status'} ${response.status_message ?? ''}`.trim(),
        { statusCode: response.status_code },
      );
    }
    return response.tasks ?? [];
  }

  /** The task as task_get returns it: 20000 with the result once ready, 40601 or 40602 while waiting. */
  async getTask(engine: Engine, providerTaskId: string): Promise<DfsTask> {
    const response = await this.call('GET', ENDPOINTS[engine].get(providerTaskId));
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }

  /** One Live request (step 10's stragglers): the answer comes back in the same call. */
  async live(engine: Engine, body: Readonly<Record<string, unknown>>): Promise<DfsTask> {
    const response = await this.call('POST', ENDPOINTS[engine].live, [body], { retryNetworkErrors: false });
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }

  /** The account balance in millionths of a dollar, or null when DataForSEO does not say. Free. */
  async balanceMicros(): Promise<number | null> {
    const response = await this.call('GET', '/v3/appendix/user_data');
    const result = response.tasks?.[0]?.result?.[0] as { money?: { balance?: unknown } } | undefined;
    const balance = result?.money?.balance;
    return typeof balance === 'number' && Number.isFinite(balance) ? Math.round(balance * 1_000_000) : null;
  }

  /**
   * Failed pingbacks from the account's error log for one API section, over at most the past 7
   * days, as DataForSEO keeps them (SP-11). Free.
   */
  async failedPingbacks(
    api: ErrorLogApi,
    window: { readonly from: Date; readonly to: Date },
    { offset = 0, limit = 1000 }: { readonly offset?: number; readonly limit?: number } = {},
  ): Promise<{ readonly entries: readonly ErrorLogEntry[]; readonly total: number }> {
    const response = await this.call('POST', `/v3/${api}/errors`, [
      {
        limit,
        offset,
        filtered_function: 'pingback_url',
        datetime_from: dfsTime(window.from),
        datetime_to: dfsTime(window.to),
      },
    ]);
    const task = response.tasks?.[0];
    if (response.status_code !== 20000 || task?.status_code !== 20000) {
      throw new DataForSeoError(
        `The ${api} error log was not returned: ${task?.status_code ?? response.status_code ?? 'no status'}`,
      );
    }
    const entries: ErrorLogEntry[] = [];
    for (const item of task.result ?? []) {
      const row = item as Record<string, unknown>;
      if (typeof row.id !== 'string') continue;
      entries.push({
        id: row.id,
        datetime: typeof row.datetime === 'string' ? row.datetime : null,
        function: typeof row.function === 'string' ? row.function : null,
        error_code: typeof row.error_code === 'number' ? row.error_code : null,
        error_message: typeof row.error_message === 'string' ? row.error_message : null,
        http_url: typeof row.http_url === 'string' ? row.http_url : null,
        http_code: typeof row.http_code === 'number' ? row.http_code : null,
      });
    }
    return { entries, total: typeof task.result_count === 'number' ? task.result_count : entries.length };
  }

  /**
   * DataForSEO Content Parsing for one page our own fetcher could not read (SP-26):
   * $0.00015 a page, $0.0015 with JavaScript.
   */
  async contentParsing(request: ContentParsingRequest): Promise<DfsTask> {
    const body: Record<string, unknown> = {
      url: request.url,
      markdown_view: true,
      enable_javascript: request.enableJavascript,
    };
    if (request.userAgent) body.custom_user_agent = request.userAgent;
    const response = await this.call('POST', '/v3/on_page/content_parsing/live', [body], {
      retryNetworkErrors: false,
    });
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }

  /**
   * A screenshot of the Google results page behind a SERP task DataForSEO still holds (step 09
   * section 4.3): $0.004 a request, within 7 days of the task's posting. The image's link lasts a
   * day. Never retried: each request is charged.
   */
  async screenshot(providerTaskId: string): Promise<DfsTask> {
    const response = await this.call('POST', SCREENSHOT_PATH, [{ task_id: providerTaskId }], {
      retryNetworkErrors: false,
    });
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }
}

export const SCREENSHOT_PATH = '/v3/serp/screenshot';

/** The image's address in a screenshot task's result, or null when it holds none. */
export function screenshotImageUrl(task: DfsTask): string | null {
  const result = task.result?.[0] as { readonly items?: unknown } | null | undefined;
  const first: unknown = Array.isArray(result?.items) ? (result.items as unknown[])[0] : undefined;
  const image = (first as { readonly image?: unknown } | null | undefined)?.image;
  return typeof image === 'string' && image.length > 0 ? image : null;
}

/**
 * DataForSEO serves screenshots from its own storage over HTTPS; the job reads no other address,
 * so a changed answer cannot point it anywhere else.
 */
export function isDataForSeoImage(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    (url.hostname === 'dataforseo.com' || url.hostname.endsWith('.dataforseo.com')) &&
    url.username === '' &&
    url.password === '' &&
    url.port === ''
  );
}
