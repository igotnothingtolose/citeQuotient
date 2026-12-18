import { callOf, type JsonRequest, type LlmCall, type LlmOutcome } from '@cq/extraction';

/** What a model said to one structured question, or why it said nothing (SP-35). */
export interface Asked<T> {
  readonly value: T | null;
  /** invalid: off the schema twice; unavailable: no model, or it failed. */
  readonly llm: 'ok' | 'invalid' | 'unavailable';
  /** The model that answered, as the provider labels it (SP-36). */
  readonly model: string | null;
  /** Every call made, to meter (F8-21). */
  readonly calls: readonly LlmCall[];
}

export interface AskOptions<T> {
  /** One call to the model, in real time; null without its key. */
  readonly call: ((request: JsonRequest) => Promise<LlmOutcome>) | null;
  readonly request: JsonRequest;
  /** Checks the JSON; null when it does not have the schema's shape. */
  readonly read: (json: unknown) => T | null;
  /** Told why the model failed; never what it was asked or answered (SP-33). */
  readonly onFailure: (reason: string) => void;
  /** The most both attempts may take together, when somebody waits. */
  readonly withinMs?: number;
}

/**
 * Asks a model one structured question, as guided setup and audits do: output off the schema is
 * asked for once more (SP-19), and a model that fails or is missing leaves the caller without an
 * answer instead of an error, so it can say "not checked" or fall back on a rule.
 */
export async function askModel<T>(options: AskOptions<T>): Promise<Asked<T>> {
  const { call, request, read, withinMs } = options;
  if (!call) return { value: null, llm: 'unavailable', model: null, calls: [] };
  const calls: LlmCall[] = [];
  const until = withinMs === undefined ? null : Date.now() + withinMs;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const left = until === null ? null : until - Date.now();
      if (left !== null && left <= 0) break;
      const outcome = await call(left === null ? request : { ...request, timeoutMs: left });
      calls.push(callOf(outcome));
      const value = outcome.status === 'ok' ? read(outcome.json) : null;
      if (value !== null) return { value, llm: 'ok', model: outcome.model, calls };
    }
    return { value: null, llm: 'invalid', model: calls.at(-1)?.model ?? null, calls };
  } catch (error) {
    options.onFailure(error instanceof Error ? error.message : 'error');
    return { value: null, llm: 'unavailable', model: null, calls };
  }
}
