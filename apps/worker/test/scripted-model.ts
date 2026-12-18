import type { BatchPoll, JsonRequest, LanguageModel, LlmOutcome } from '@cq/extraction';

/** What a scripted model answers to one call: JSON, output off the schema, or an error. */
export type Reply = { readonly json: unknown } | 'invalid' | Error;

/**
 * A model for the tests of guided setup (step 07) and audits (step 10): no network. It answers each
 * real-time call with the next scripted reply and keeps what it was asked.
 */
export class ScriptedModel implements LanguageModel {
  readonly provider = 'anthropic' as const;
  readonly model = 'claude-haiku-5-5';
  readonly requests: JsonRequest[] = [];

  constructor(private readonly replies: Reply[]) {}

  extract(request: JsonRequest): Promise<LlmOutcome> {
    this.requests.push(request);
    const reply = this.replies.shift();
    if (reply === undefined) return Promise.reject(new Error('no reply scripted'));
    if (reply instanceof Error) return Promise.reject(reply);
    const call = {
      provider: this.provider,
      model: this.model,
      timing: 'realtime',
      usage: {
        inputTokens: 900,
        outputTokens: 200,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
      },
      costMicros: 1_900,
      latencyMs: 700,
    } as const;
    return Promise.resolve(
      reply === 'invalid'
        ? { ...call, status: 'invalid', reason: 'not JSON' }
        : { ...call, status: 'ok', json: reply.json },
    );
  }

  reason(): Promise<LlmOutcome> {
    return Promise.reject(new Error('not used by setup'));
  }

  submitBatch(): Promise<string> {
    return Promise.reject(new Error('not used by setup'));
  }

  pollBatch(): Promise<BatchPoll> {
    return Promise.reject(new Error('not used by setup'));
  }
}
