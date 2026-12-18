import type { LlmProvider, LlmTiming } from '@cq/core';

/**
 * One model interface with an Anthropic and a Google implementation, so the extraction model is
 * chosen by configuration (step 05 section 4.5, SP-24, D7). Every call is a structured-output call:
 * fixed instructions, a JSON schema, no tools, and the answer or page text passed as data (F1-17,
 * F5-14). Each call reports its tokens and cost, for a usage event (WK-05).
 */

/** The extraction candidates of the week-1 model test (D7). */
export const EXTRACTION_MODELS = ['haiku-5.5', 'gemini-2.5-flash-lite'] as const;
export type ExtractionModelId = (typeof EXTRACTION_MODELS)[number];

export type Provider = LlmProvider;

/** A JSON schema in the subset both providers' structured output accept. */
export type JsonSchema = Readonly<Record<string, unknown>>;

export interface JsonRequest {
  /** Fixed instructions, byte-identical for every call of a kind, so the provider caches them. */
  readonly instructions: string;
  /** Context many calls share (a project's brand list and facts), cached after the instructions. */
  readonly context?: string;
  /** This call's own input: the answer or the domains, always data. */
  readonly input: string;
  readonly schema: JsonSchema;
  /** Room for the output (and any thinking, which counts toward it). */
  readonly maxOutputTokens: number;
  /**
   * How long the call may take, its own retries included, when somebody waits for it (an audit):
   * shorter than the client's limit. Batches do not read it.
   */
  readonly timeoutMs?: number;
}

export interface LlmUsage {
  /** Prompt tokens read at the full price (not from the cache). */
  readonly inputTokens: number;
  /** Output tokens, thinking included (both providers bill thinking as output). */
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** The part of the output that was thinking, when the provider says. */
  readonly thinkingTokens: number;
}

/** What one call cost and which model served it (the model label, as SP-36 asks of answers). */
export interface LlmCall {
  readonly provider: Provider;
  /** The model that answered, as the provider labels it (`claude-haiku-5-5`, `gemini-2.5-flash-lite`). */
  readonly model: string;
  readonly timing: LlmTiming;
  readonly usage: LlmUsage;
  /** US dollars in millionths, at list price (the Gemini free tier still shows what Gemini would cost). */
  readonly costMicros: number;
  /** Round trip in milliseconds; null for batch calls. */
  readonly latencyMs: number | null;
}

/**
 * A call's result. `ok` carries the parsed JSON, not yet checked against the schema; `invalid`
 * is output that is not JSON, was cut off, or was refused, and the caller retries once (SP-19).
 * Transport and API errors are thrown: the job retries.
 */
export type LlmOutcome =
  | (LlmCall & { readonly status: 'ok'; readonly json: unknown })
  | (LlmCall & { readonly status: 'invalid'; readonly reason: string });

/** The cost record of an outcome, without its output. */
export function callOf(outcome: LlmOutcome): LlmCall {
  return {
    provider: outcome.provider,
    model: outcome.model,
    timing: outcome.timing,
    usage: outcome.usage,
    costMicros: outcome.costMicros,
    latencyMs: outcome.latencyMs,
  };
}

/** A request inside a batch, keyed by an id of letters, digits, `_` and `-` (at most 64). */
export interface BatchItem {
  readonly id: string;
  readonly request: JsonRequest;
}

/** A batch item the provider could not answer (errored, expired or cancelled): retry it in real time. */
export interface BatchFailure {
  readonly status: 'failed';
  readonly reason: string;
}

export type BatchPoll =
  | { readonly status: 'running' }
  | { readonly status: 'ended'; readonly results: ReadonlyMap<string, LlmOutcome | BatchFailure> };

export interface LanguageModel {
  readonly provider: Provider;
  /** The extraction model's id at the provider. */
  readonly model: string;
  /** Extraction-class work in real time: one answer, or a handful of domains (daily prompts, audits). */
  extract(request: JsonRequest): Promise<LlmOutcome>;
  /**
   * Sonnet-class work for later steps (R-12): question drafting, fix ranking, briefs and report
   * narratives. Structured output too.
   */
  reason(request: JsonRequest): Promise<LlmOutcome>;
  /** Submits extraction calls to the provider's batch API (half price, within 24 hours; F2-19, SP-37). */
  submitBatch(items: readonly BatchItem[]): Promise<string>;
  /**
   * Reads a batch. `order` is the item ids in the order submitted, for a provider whose results
   * may not echo them (Gemini); the worker keeps it with the batch.
   */
  pollBatch(batchId: string, order?: readonly string[]): Promise<BatchPoll>;
}

/** Thrown when a provider has no model for a kind of work, or a batch cannot be read. */
export class LlmError extends Error {
  override readonly name = 'LlmError';
}

export const BATCH_ITEM_ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function checkBatchItems(items: readonly BatchItem[]): void {
  if (items.length === 0) throw new LlmError('a batch needs at least one request');
  const seen = new Set<string>();
  for (const item of items) {
    if (!BATCH_ITEM_ID.test(item.id))
      throw new LlmError(`batch item id "${item.id}" is not 1-64 letters, digits, _ or -`);
    if (seen.has(item.id)) throw new LlmError(`batch item id "${item.id}" is used twice`);
    seen.add(item.id);
  }
}

/** Parses a model's text output as JSON, or says why it cannot. */
export function parseJsonText(text: string): { ok: true; json: unknown } | { ok: false; reason: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, reason: 'empty output' };
  try {
    return { ok: true, json: JSON.parse(trimmed) as unknown };
  } catch {
    return { ok: false, reason: 'output is not valid JSON' };
  }
}
