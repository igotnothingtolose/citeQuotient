import { storableText, type LlmTiming } from '@cq/core';
import { costMicros } from './pricing';
import {
  checkBatchItems,
  LlmError,
  parseJsonText,
  type BatchFailure,
  type BatchItem,
  type BatchPoll,
  type JsonRequest,
  type LanguageModel,
  type LlmOutcome,
  type LlmUsage,
} from './types';

/**
 * The Google implementation: Gemini 2.5 Flash-Lite through the Gemini API's REST endpoints
 * (`generateContent`, and `batchGenerateContent` for weekly batches), with JSON output against
 * the schema, thinking off and temperature 0. Called with `fetch` rather than Google's SDK, whose
 * dependency tree is far larger than these two calls need. The key goes in the `x-goog-api-key`
 * header, never in a URL. Gemini caches long shared prefixes on its own (implicit caching), so the
 * instructions and project context come first. The free tier has no batch API.
 */

export const GEMINI_FLASH_LITE = 'gemini-2.5-flash-lite';
const API = 'https://generativelanguage.googleapis.com/v1beta';

export interface GeminiOptions {
  readonly apiKey: string;
  readonly extractionModel?: string;
  readonly timeoutMs?: number;
  /** For tests: a fake transport. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

/** A Gemini API error; 429 and 5xx are worth retrying. */
export class GeminiHttpError extends LlmError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  get retryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  modelVersion?: string;
}

interface InlinedResponse {
  response?: GeminiResponse;
  error?: { message?: string; code?: number };
  metadata?: { key?: string };
}

interface BatchOperation {
  name?: string;
  state?: string;
  metadata?: { state?: string; output?: { inlinedResponses?: { inlinedResponses?: InlinedResponse[] } } };
  done?: boolean;
  response?: { inlinedResponses?: { inlinedResponses?: InlinedResponse[] } | InlinedResponse[] };
  dest?: { inlinedResponses?: InlinedResponse[] };
  error?: { message?: string };
}

const RUNNING = /(?:PENDING|RUNNING|UNSPECIFIED)$/;
const SUCCEEDED = /SUCCEEDED$/;

export class GeminiModel implements LanguageModel {
  readonly provider = 'google' as const;
  readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  /** The keys of each submitted batch, in order, for responses that do not echo them. */
  private readonly submitted = new Map<string, readonly string[]>();

  constructor(options: GeminiOptions) {
    if (options.apiKey.trim() === '') throw new LlmError('GEMINI_API_KEY is empty');
    this.apiKey = options.apiKey;
    this.model = options.extractionModel ?? GEMINI_FLASH_LITE;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.fetcher = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async extract(request: JsonRequest): Promise<LlmOutcome> {
    const started = this.now();
    const body = await this.post(
      `${API}/models/${this.model}:generateContent`,
      this.body(request),
      request.timeoutMs,
    );
    return this.outcome(body as GeminiResponse, 'realtime', this.now() - started);
  }

  reason(): Promise<LlmOutcome> {
    return Promise.reject(
      new LlmError('Sonnet-class work runs on Claude Sonnet 5.5 (R-12); Gemini serves extraction only'),
    );
  }

  async submitBatch(items: readonly BatchItem[]): Promise<string> {
    checkBatchItems(items);
    const operation = (await this.post(`${API}/models/${this.model}:batchGenerateContent`, {
      batch: {
        display_name: `extraction-${items.length}`,
        input_config: {
          requests: {
            requests: items.map((item) => ({ request: this.body(item.request), metadata: { key: item.id } })),
          },
        },
      },
    })) as BatchOperation;
    if (!operation.name) throw new LlmError('Gemini returned no batch name');
    this.submitted.set(
      operation.name,
      items.map((item) => item.id),
    );
    return operation.name;
  }

  /**
   * Reads a batch. Inline results come back in request order; the key is matched when the API
   * echoes it, by position otherwise (the worker stores the order with the batch).
   */
  async pollBatch(batchId: string, order?: readonly string[]): Promise<BatchPoll> {
    const operation = (await this.get(`${API}/${batchId}`)) as BatchOperation;
    const state = operation.metadata?.state ?? operation.state ?? '';
    if (RUNNING.test(state) || (state === '' && operation.done !== true)) return { status: 'running' };
    const keys = order ?? this.submitted.get(batchId) ?? [];
    const results = new Map<string, LlmOutcome | BatchFailure>();
    if (!SUCCEEDED.test(state) && state !== '') {
      for (const key of keys) results.set(key, { status: 'failed', reason: `batch ${state.toLowerCase()}` });
      return { status: 'ended', results };
    }
    inlined(operation).forEach((entry, index) => {
      const key = entry.metadata?.key ?? keys[index];
      if (key === undefined) return;
      if (entry.response) results.set(key, this.outcome(entry.response, 'batch', null));
      else results.set(key, { status: 'failed', reason: entry.error?.message ?? 'no response' });
    });
    for (const key of keys) {
      if (!results.has(key)) results.set(key, { status: 'failed', reason: 'missing from the batch output' });
    }
    return { status: 'ended', results };
  }

  private body(request: JsonRequest): unknown {
    const system = request.context ? `${request.instructions}\n\n${request.context}` : request.instructions;
    return {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: storableText(request.input) }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: request.schema,
        maxOutputTokens: request.maxOutputTokens,
        temperature: 0,
        thinkingConfig: { thinkingBudget: 0 },
      },
    };
  }

  private outcome(response: GeminiResponse, timing: LlmTiming, latencyMs: number | null): LlmOutcome {
    const meta = response.usageMetadata ?? {};
    const cached = meta.cachedContentTokenCount ?? 0;
    const thinking = meta.thoughtsTokenCount ?? 0;
    const usage: LlmUsage = {
      inputTokens: Math.max(0, (meta.promptTokenCount ?? 0) - cached),
      outputTokens: (meta.candidatesTokenCount ?? 0) + thinking,
      cacheReadTokens: cached,
      cacheWriteTokens: 0,
      thinkingTokens: thinking,
    };
    const model = response.modelVersion ?? this.model;
    const call = {
      provider: this.provider,
      model,
      timing,
      usage,
      costMicros: costMicros(model, this.model, timing, usage),
      latencyMs,
    };
    if (response.promptFeedback?.blockReason) {
      return { ...call, status: 'invalid', reason: `blocked: ${response.promptFeedback.blockReason}` };
    }
    const candidate = response.candidates?.[0];
    if (candidate?.finishReason !== 'STOP') {
      return { ...call, status: 'invalid', reason: `stopped: ${candidate?.finishReason ?? 'no candidate'}` };
    }
    const text = (candidate.content?.parts ?? [])
      .filter((part) => part.thought !== true)
      .map((part) => part.text ?? '')
      .join('');
    const parsed = parseJsonText(text);
    return parsed.ok
      ? { ...call, status: 'ok', json: parsed.json }
      : { ...call, status: 'invalid', reason: parsed.reason };
  }

  private post(url: string, body: unknown, timeoutMs?: number): Promise<unknown> {
    return this.send(url, { method: 'POST', body: JSON.stringify(body) }, timeoutMs);
  }

  private get(url: string): Promise<unknown> {
    return this.send(url, { method: 'GET' });
  }

  private async send(
    url: string,
    init: { method: string; body?: string },
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    const response = await this.fetcher(url, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      signal: AbortSignal.timeout(Math.min(timeoutMs, this.timeoutMs)),
    });
    if (!response.ok) {
      // The body may echo the request; keep only the status and Google's short message.
      let message = `Gemini API ${response.status}`;
      try {
        const error = ((await response.json()) as { error?: { status?: string } }).error;
        if (error?.status) message += ` ${error.status}`;
      } catch {
        // No JSON body.
      }
      throw new GeminiHttpError(response.status, message);
    }
    const body: unknown = await response.json();
    return body;
  }
}

function inlined(operation: BatchOperation): InlinedResponse[] {
  const response = operation.response?.inlinedResponses;
  if (Array.isArray(response)) return response;
  return (
    response?.inlinedResponses ??
    operation.dest?.inlinedResponses ??
    operation.metadata?.output?.inlinedResponses?.inlinedResponses ??
    []
  );
}
