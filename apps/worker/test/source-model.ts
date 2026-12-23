import type { BatchPoll, JsonRequest, LanguageModel, LlmOutcome } from '@cq/extraction';
import { BRIEF_INSTRUCTIONS, FACT_CHECK_INSTRUCTIONS, PAGE_QUESTION_INSTRUCTIONS } from '@cq/source-gaps';

type Answer = (input: never) => unknown;

export interface SourceAnswers {
  /** The small model on a page's passages: `{companies: [{id, named, quote}]}`. */
  readonly page?: (input: { readonly companies: readonly { readonly id: string }[] }) => unknown;
  /** The small model on one of the client's pages: `{conflicts: [{fact_id, says, quote}]}`. */
  readonly facts?: (input: {
    readonly facts: readonly { readonly id: string; readonly value: string }[];
    readonly page: { readonly text: string };
  }) => unknown;
  /** Claude Sonnet on a fix: `{what, why, outline, outreach}`. */
  readonly brief?: (input: { readonly fix: { readonly kind: string; readonly title: string } }) => unknown;
}

/**
 * The models of source gaps (step 12) in one, with no network: each kind of question is answered as the
 * test says, and one the test has no answer for fails as in an outage. Keeps what it was asked.
 */
export class SourceModel implements LanguageModel {
  readonly provider = 'anthropic' as const;
  readonly model = 'claude-haiku-5-5';
  readonly asked: JsonRequest[] = [];

  constructor(private readonly answers: SourceAnswers = {}) {}

  extract(request: JsonRequest): Promise<LlmOutcome> {
    if (request.instructions === PAGE_QUESTION_INSTRUCTIONS)
      return this.reply(request, this.answers.page, 300);
    if (request.instructions === FACT_CHECK_INSTRUCTIONS) return this.reply(request, this.answers.facts, 400);
    return Promise.reject(new Error('not asked by source gaps'));
  }

  reason(request: JsonRequest): Promise<LlmOutcome> {
    if (request.instructions !== BRIEF_INSTRUCTIONS)
      return Promise.reject(new Error('not asked by source gaps'));
    return this.reply(request, this.answers.brief, 14_000);
  }

  submitBatch(): Promise<string> {
    return Promise.reject(new Error('not used by source gaps'));
  }

  pollBatch(): Promise<BatchPoll> {
    return Promise.reject(new Error('not used by source gaps'));
  }

  private reply(request: JsonRequest, answer: Answer | undefined, costMicros: number): Promise<LlmOutcome> {
    this.asked.push(request);
    if (!answer) return Promise.reject(new Error('503 overloaded'));
    return Promise.resolve({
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
      costMicros,
      latencyMs: 700,
      status: 'ok',
      json: answer(JSON.parse(request.input) as never),
    });
  }
}
