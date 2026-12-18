import Anthropic from '@anthropic-ai/sdk';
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
 * The Anthropic implementation: Claude Haiku 5.5 for extraction, Claude Sonnet 5.5 for the
 * Sonnet-class work (R-12). Structured output through `output_config.format`, no tools, and prompt
 * caching on the fixed instructions and on the project context (SP-23). Claude Haiku 5.5 thinks
 * adaptively; a low effort keeps it short on a task this simple.
 */

export const HAIKU_5_5 = 'claude-haiku-5-5';
export const SONNET_5_5 = 'claude-sonnet-5-5';

export interface AnthropicOptions {
  /**
   * The founders' key for the account they chose (SP-32). Always explicit: the SDK would otherwise
   * fall back to whatever credentials the machine has, which may be someone else's account.
   */
  readonly apiKey: string;
  readonly extractionModel?: string;
  readonly reasoningModel?: string;
  /** `low` by default for extraction; the week-1 test can try others. */
  readonly effort?: 'low' | 'medium' | 'high';
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs?: number;
  /** For tests: a fake transport. */
  readonly fetch?: typeof fetch;
  readonly maxRetries?: number;
  readonly now?: () => number;
}

export class AnthropicModel implements LanguageModel {
  readonly provider = 'anthropic' as const;
  readonly model: string;
  private readonly reasoningModel: string;
  private readonly effort: 'low' | 'medium' | 'high';
  private readonly client: Anthropic;
  private readonly now: () => number;

  constructor(options: AnthropicOptions) {
    if (options.apiKey.trim() === '') throw new LlmError('ANTHROPIC_API_KEY is empty');
    this.model = options.extractionModel ?? HAIKU_5_5;
    this.reasoningModel = options.reasoningModel ?? SONNET_5_5;
    this.effort = options.effort ?? 'low';
    this.now = options.now ?? Date.now;
    this.client = new Anthropic({
      apiKey: options.apiKey,
      timeout: options.timeoutMs ?? 120_000,
      maxRetries: options.maxRetries ?? 2,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  extract(request: JsonRequest): Promise<LlmOutcome> {
    return this.call(this.model, this.effort, request);
  }

  reason(request: JsonRequest): Promise<LlmOutcome> {
    return this.call(this.reasoningModel, 'medium', request);
  }

  async submitBatch(items: readonly BatchItem[]): Promise<string> {
    checkBatchItems(items);
    const batch = await this.client.messages.batches.create({
      requests: items.map((item) => ({
        custom_id: item.id,
        params: this.params(this.model, this.effort, item.request),
      })),
    });
    return batch.id;
  }

  async pollBatch(batchId: string): Promise<BatchPoll> {
    const batch = await this.client.messages.batches.retrieve(batchId);
    if (batch.processing_status !== 'ended') return { status: 'running' };
    const results = new Map<string, LlmOutcome | BatchFailure>();
    for await (const entry of await this.client.messages.batches.results(batchId)) {
      const result = entry.result;
      if (result.type === 'succeeded') {
        results.set(entry.custom_id, this.outcome(result.message, 'batch', null));
      } else {
        const reason = result.type === 'errored' ? `errored: ${result.error.error.type}` : result.type;
        results.set(entry.custom_id, { status: 'failed', reason });
      }
    }
    return { status: 'ended', results };
  }

  private async call(
    model: string,
    effort: 'low' | 'medium' | 'high',
    request: JsonRequest,
  ): Promise<LlmOutcome> {
    const started = this.now();
    const message = await this.client.messages.create(
      this.params(model, effort, request),
      request.timeoutMs === undefined ? undefined : { signal: AbortSignal.timeout(request.timeoutMs) },
    );
    return this.outcome(message, 'realtime', this.now() - started, model);
  }

  private params(
    model: string,
    effort: 'low' | 'medium' | 'high',
    request: JsonRequest,
  ): Anthropic.MessageCreateParamsNonStreaming {
    const system: Anthropic.TextBlockParam[] = [
      { type: 'text', text: request.instructions, cache_control: { type: 'ephemeral' } },
    ];
    if (request.context !== undefined && request.context !== '') {
      system.push({ type: 'text', text: request.context, cache_control: { type: 'ephemeral' } });
    }
    return {
      model,
      max_tokens: request.maxOutputTokens,
      system,
      messages: [{ role: 'user', content: storableText(request.input) }],
      output_config: { effort, format: { type: 'json_schema', schema: { ...request.schema } } },
    };
  }

  private outcome(
    message: Anthropic.Message,
    timing: LlmTiming,
    latencyMs: number | null,
    requested = this.model,
  ): LlmOutcome {
    const usage: LlmUsage = {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
      thinkingTokens: message.usage.output_tokens_details?.thinking_tokens ?? 0,
    };
    const call = {
      provider: this.provider,
      model: message.model,
      timing,
      usage,
      costMicros: costMicros(message.model, requested, timing, usage),
      latencyMs,
    };
    if (message.stop_reason !== 'end_turn') {
      return { ...call, status: 'invalid', reason: `stopped: ${message.stop_reason ?? 'unknown'}` };
    }
    const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
    const parsed = parseJsonText(text);
    return parsed.ok
      ? { ...call, status: 'ok', json: parsed.json }
      : { ...call, status: 'invalid', reason: parsed.reason };
  }
}
