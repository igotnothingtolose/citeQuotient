/**
 * A small DataForSEO client for the step 02 tools: task_post, task_get, Live and the balance.
 * Credentials come from DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD only; they are never printed
 * or written to a file. Tests always pass a fake `fetch`: the step 02 tools never call the live
 * API on their own (decision S02-01), only when a founder runs a posting command.
 */
import type { Engine } from '@cq/core';
import { ENDPOINTS, OK } from './engines';
import type { SavedTask } from './report';

export const LIVE_API = 'https://api.dataforseo.com';
export const SANDBOX_API = 'https://sandbox.dataforseo.com';

/** One task in a DataForSEO response. */
export interface ApiTask extends SavedTask {
  readonly id?: string;
  readonly status_code?: number;
  readonly status_message?: string;
  readonly cost?: number;
  readonly data?: Readonly<Record<string, unknown>>;
}

interface ApiResponse {
  readonly status_code?: number;
  readonly status_message?: string;
  readonly tasks?: readonly ApiTask[];
}

export interface ApiOptions {
  readonly login: string;
  readonly password: string;
  readonly sandbox: boolean;
  readonly fetch: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  /** ChatGPT and Gemini Live calls can take up to 120 s. */
  readonly timeoutMs?: number;
  readonly attempts?: number;
}

export class ApiError extends Error {}

export class DataForSeoApi {
  readonly base: string;
  private readonly authorization: string;
  private readonly options: ApiOptions;

  constructor(options: ApiOptions) {
    this.options = options;
    this.base = options.sandbox ? SANDBOX_API : LIVE_API;
    this.authorization = `Basic ${Buffer.from(`${options.login}:${options.password}`).toString('base64')}`;
  }

  /** Builds a client from the environment, refusing to start without credentials. */
  static fromEnv(env: NodeJS.ProcessEnv, sandbox: boolean, fetchImpl: typeof fetch): DataForSeoApi {
    const login = env.DATAFORSEO_LOGIN?.trim();
    const password = env.DATAFORSEO_PASSWORD?.trim();
    if (!login || !password) {
      throw new ApiError(
        'Set DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD in this shell first (read -rs keeps the password off the screen).',
      );
    }
    return new DataForSeoApi({ login, password, sandbox, fetch: fetchImpl });
  }

  /**
   * One API call, retried up to 3 times on server errors and rate limits, and on network errors
   * unless `retryNetworkErrors` is false: a task_post whose answer is lost may still have created
   * (and charged for) its tasks, so it is not sent again blindly.
   */
  async call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    { retryNetworkErrors = true }: { readonly retryNetworkErrors?: boolean } = {},
  ): Promise<ApiResponse> {
    const { attempts = 3, timeoutMs = 130_000 } = this.options;
    const sleep = this.options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const response = await this.options.fetch(this.base + path, {
          method,
          headers: { Authorization: this.authorization, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (response.status === 401 || response.status === 403) {
          // The answer is not echoed: nothing about the credentials reaches the terminal.
          throw new ApiError(
            `DataForSEO refused the login (HTTP ${response.status}). Check the API login and password.`,
          );
        }
        if (response.status >= 500 || response.status === 429) {
          lastError = new ApiError(`HTTP ${response.status} on ${path}`);
        } else if (!response.ok) {
          throw new ApiError(`HTTP ${response.status} on ${path}: ${(await response.text()).slice(0, 300)}`);
        } else {
          return (await response.json()) as ApiResponse;
        }
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (!retryNetworkErrors) {
          throw new ApiError(
            `No answer from DataForSEO to ${method} ${path}, so it may or may not have gone through.`,
            { cause: error },
          );
        }
        lastError = error;
      }
      if (attempt < attempts) await sleep(3000 * attempt);
    }
    throw new ApiError(`${method} ${path} failed after ${attempts} attempts`, { cause: lastError });
  }

  /** The account balance in dollars, or undefined when DataForSEO does not say. */
  async balance(): Promise<number | undefined> {
    try {
      const response = await this.call('GET', '/v3/appendix/user_data');
      const result = response.tasks?.[0]?.result?.[0] as { money?: { balance?: unknown } } | undefined;
      const balance = result?.money?.balance;
      return typeof balance === 'number' ? balance : undefined;
    } catch (error) {
      if (error instanceof ApiError && error.message.startsWith('DataForSEO refused')) throw error;
      return undefined;
    }
  }

  /** Posts up to 100 tasks for one engine; returns one entry per task, in DataForSEO's order. */
  async post(
    engine: Engine,
    bodies: readonly Readonly<Record<string, unknown>>[],
  ): Promise<readonly ApiTask[]> {
    const response = await this.call('POST', ENDPOINTS[engine].post, bodies, { retryNetworkErrors: false });
    if (response.status_code !== OK) {
      throw new ApiError(
        `task_post for ${engine} refused: ${response.status_code} ${response.status_message ?? ''}`,
      );
    }
    return response.tasks ?? [];
  }

  /** The task as task_get returns it: status 20000 with the result once ready, 40601 or 40602 while waiting. */
  async get(engine: Engine, taskId: string): Promise<ApiTask> {
    const response = await this.call('GET', ENDPOINTS[engine].get(taskId));
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }

  /** The language codes an engine accepts, from its free languages list. */
  async languages(engine: Engine): Promise<string[]> {
    const response = await this.call('GET', ENDPOINTS[engine].languages);
    const task = response.tasks?.[0];
    if (response.status_code !== 20000 || task?.status_code !== 20000) {
      const reason = task?.status_message ?? response.status_message ?? 'no answer';
      throw new ApiError(`DataForSEO did not return the ${engine} languages list: ${reason}`);
    }
    const result = task.result as ReadonlyArray<{ language_code?: unknown }> | null | undefined;
    const codes = (result ?? []).flatMap((entry) =>
      typeof entry.language_code === 'string' ? [entry.language_code] : [],
    );
    // An empty or unreadable list must not read as "Hindi is not listed".
    if (codes.length === 0)
      throw new ApiError(`DataForSEO's ${engine} languages list had no language codes.`);
    return codes;
  }

  /** One Live request: the answer comes back in the same call. */
  async live(engine: Engine, body: Readonly<Record<string, unknown>>): Promise<ApiTask> {
    const response = await this.call('POST', ENDPOINTS[engine].live, [body]);
    return (
      response.tasks?.[0] ?? { status_code: response.status_code, status_message: response.status_message }
    );
  }
}
