import {
  DOMAIN_INSTRUCTIONS,
  type BatchItem,
  type BatchPoll,
  type JsonRequest,
  type LanguageModel,
  type LlmOutcome,
} from '@cq/extraction';

/*
 * A language model for the worker's tests: no network. It answers an extraction request by naming
 * every tracked brand whose name appears in the answer, plus the unknown brands it is told about,
 * and a domain request by calling every site a review site. Batches end when the test says so.
 */

export interface FakeModelOptions {
  /** Names the model reports as unknown brands (`matched_brand_id: null`) when they appear. */
  readonly unknown?: readonly string[];
  /** Claims returned for every extraction. */
  readonly claims?: readonly unknown[];
}

const CALL = {
  usage: {
    inputTokens: 320,
    outputTokens: 180,
    cacheReadTokens: 900,
    cacheWriteTokens: 0,
    thinkingTokens: 0,
  },
};

export class FakeModel implements LanguageModel {
  readonly provider = 'anthropic' as const;
  readonly model = 'claude-haiku-5-5';
  /** Every real-time request, in order. */
  readonly requests: JsonRequest[] = [];
  readonly batches = new Map<string, { items: readonly BatchItem[]; ended: boolean }>();
  /** While true, every real-time call throws, as an outage does. */
  down = false;

  constructor(private readonly options: FakeModelOptions = {}) {}

  get extractionCalls(): number {
    return this.requests.filter((request) => request.instructions !== DOMAIN_INSTRUCTIONS).length;
  }

  get domainCalls(): number {
    return this.requests.filter((request) => request.instructions === DOMAIN_INSTRUCTIONS).length;
  }

  extract(request: JsonRequest): Promise<LlmOutcome> {
    if (this.down) return Promise.reject(new Error('503 overloaded'));
    this.requests.push(request);
    return Promise.resolve(this.answer(request, 'realtime'));
  }

  reason(_request: JsonRequest): Promise<LlmOutcome> {
    return Promise.reject(new Error('not used by extraction'));
  }

  submitBatch(items: readonly BatchItem[]): Promise<string> {
    const id = `msgbatch_fake_${this.batches.size + 1}`;
    this.batches.set(id, { items, ended: false });
    return Promise.resolve(id);
  }

  pollBatch(batchId: string): Promise<BatchPoll> {
    const batch = this.batches.get(batchId);
    if (!batch) return Promise.reject(new Error(`no batch ${batchId}`));
    if (!batch.ended) return Promise.resolve({ status: 'running' });
    return Promise.resolve({
      status: 'ended',
      results: new Map(batch.items.map((item) => [item.id, this.answer(item.request, 'batch')])),
    });
  }

  /** Marks a batch finished, as the provider does within 24 hours. */
  finish(batchId: string): void {
    const batch = this.batches.get(batchId);
    if (batch) batch.ended = true;
  }

  private answer(request: JsonRequest, timing: 'realtime' | 'batch'): LlmOutcome {
    const call = {
      provider: this.provider,
      model: this.model,
      timing,
      ...CALL,
      // Batches are billed at half price.
      costMicros: timing === 'batch' ? 60 : 120,
      latencyMs: timing === 'batch' ? null : 700,
    };
    if (request.instructions === DOMAIN_INSTRUCTIONS) {
      const domains = request.input.split('\n').filter((line) => line.trim() !== '');
      return {
        ...call,
        status: 'ok',
        json: { domains: domains.map((domain) => ({ domain, kind: 'review_site' })) },
      };
    }
    const text = request.input.toLowerCase();
    const brands: unknown[] = [];
    // Context lines read "b1 (client): Corvana | कोर्वाना".
    for (const line of (request.context ?? '').split('\n')) {
      const match = /^(b\d+)(?: \(client\))?: (.+)$/.exec(line);
      if (!match) continue;
      const names = match[2]!.split(' | ');
      const named = names.find((name) => text.includes(name.toLowerCase()));
      if (named) brands.push({ name: named, matched_brand_id: match[1], sentiment: 'positive', phrases: [] });
    }
    for (const name of this.options.unknown ?? []) {
      if (text.includes(name.toLowerCase())) {
        brands.push({ name, matched_brand_id: null, sentiment: 'neutral', phrases: [] });
      }
    }
    return { ...call, status: 'ok', json: { brands, claims: this.options.claims ?? [] } };
  }
}
