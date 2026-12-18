import { DRAFT_INSTRUCTIONS, FIX_INSTRUCTIONS } from '@cq/audit';
import type { JsonRequest, LlmOutcome } from '@cq/extraction';
import { FACTS_INSTRUCTIONS, NAME_CHECK_INSTRUCTIONS } from '@cq/onboarding';
import { FakeModel, type FakeModelOptions } from './fake-model';

export interface AuditModelOptions extends FakeModelOptions {
  /** Answers by instructions; null is a call the model cannot answer, as in an outage. */
  readonly names?: unknown;
  readonly facts?: unknown;
  readonly questions?: unknown;
  readonly fixes?: (input: {
    readonly fixes: readonly { readonly id: string; readonly title: string; readonly detail: string }[];
  }) => unknown;
}

/**
 * The models of an audit (step 10) in one, with no network: the extraction model's name checks, facts
 * and readings, and what Claude Sonnet is asked, the questions and the wording of the fixes.
 */
export class AuditModel extends FakeModel {
  readonly reasoned: JsonRequest[] = [];

  constructor(private readonly replies: AuditModelOptions = {}) {
    super(replies);
  }

  override extract(request: JsonRequest): Promise<LlmOutcome> {
    if (request.instructions === NAME_CHECK_INSTRUCTIONS)
      return this.reply(request, this.replies.names ?? { names: [] });
    if (request.instructions === FACTS_INSTRUCTIONS)
      return this.reply(request, this.replies.facts ?? { facts: [] });
    return super.extract(request);
  }

  override reason(request: JsonRequest): Promise<LlmOutcome> {
    this.reasoned.push(request);
    if (request.instructions === DRAFT_INSTRUCTIONS) return this.reply(request, this.replies.questions);
    if (request.instructions === FIX_INSTRUCTIONS)
      return this.reply(
        request,
        this.replies.fixes?.(
          JSON.parse(request.input) as Parameters<NonNullable<AuditModelOptions['fixes']>>[0],
        ),
      );
    return Promise.reject(new Error('not asked by an audit'));
  }

  private reply(request: JsonRequest, json: unknown): Promise<LlmOutcome> {
    if (this.down || json === undefined) return Promise.reject(new Error('503 overloaded'));
    if (request.instructions === NAME_CHECK_INSTRUCTIONS || request.instructions === FACTS_INSTRUCTIONS)
      this.requests.push(request);
    return Promise.resolve({
      provider: this.provider,
      model: this.model,
      timing: 'realtime',
      usage: {
        inputTokens: 900,
        outputTokens: 300,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinkingTokens: 0,
      },
      costMicros: 1_000,
      latencyMs: 900,
      status: 'ok',
      json,
    });
  }
}
