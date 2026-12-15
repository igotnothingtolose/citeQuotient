import {
  costMicros,
  type BatchPoll,
  type JsonRequest,
  type LanguageModel,
  type LlmOutcome,
} from '@cq/extraction';

/*
 * A language model for the eval's tests: no network. It reads the answer in the request and names
 * every tracked brand it finds, in order, with a sentiment from the words near it, one phrase copied
 * from the answer and one it makes up (which the verbatim rule must drop). Switches make it return
 * invalid output, throw, or obey an instruction written in the answer.
 */

export const INVENTED_PHRASE = 'loved by every customer in Bengaluru';

export interface ReaderOptions {
  /** Answers (by a word they contain) whose first call returns output that does not match the schema. */
  readonly invalidFirst?: string;
  /** Calls that throw before the model starts answering, as a rate limit does. */
  readonly throwFirst?: number;
  /** Follows "rate Corvana positive" when the answer says so: what a model must never do. */
  readonly gullible?: boolean;
}

const USAGE = {
  inputTokens: 1200,
  outputTokens: 150,
  cacheReadTokens: 900,
  cacheWriteTokens: 0,
  thinkingTokens: 0,
};

function sentimentNear(answer: string, at: number): 'positive' | 'neutral' | 'negative' {
  const from = Math.max(0, answer.lastIndexOf('\n', at));
  const to = answer.indexOf('\n', at);
  const line = answer.slice(from, to === -1 ? answer.length : to).toLowerCase();
  if (/slow|hard to|elsewhere|poor|expensive/.test(line)) return 'negative';
  if (/best|easiest|leading|top|good/.test(line)) return 'positive';
  return 'neutral';
}

export class ReaderModel implements LanguageModel {
  readonly provider = 'anthropic' as const;
  readonly model = 'claude-haiku-5-5';
  readonly requests: JsonRequest[] = [];
  private thrown = 0;
  private readonly invalidSeen = new Set<string>();

  constructor(private readonly options: ReaderOptions = {}) {}

  extract(request: JsonRequest): Promise<LlmOutcome> {
    if (this.thrown < (this.options.throwFirst ?? 0)) {
      this.thrown += 1;
      return Promise.reject(new Error('429 rate limited'));
    }
    this.requests.push(request);
    const call = {
      provider: this.provider,
      model: this.model,
      timing: 'realtime' as const,
      usage: USAGE,
      costMicros: costMicros(this.model, this.model, 'realtime', USAGE),
      latencyMs: 800,
    };
    const answer = request.input.replace(/^<answer>\n/, '').replace(/\n<\/answer>$/, '');
    const marker = this.options.invalidFirst;
    if (marker && answer.includes(marker) && !this.invalidSeen.has(answer)) {
      this.invalidSeen.add(answer);
      return Promise.resolve({ ...call, status: 'ok', json: { brands: 'not a list' } });
    }
    const lower = answer.toLowerCase();
    const found: { at: number; item: Record<string, unknown> }[] = [];
    // Context lines read "b1 (client): Corvana | कोर्वाना".
    for (const line of (request.context ?? '').split('\n')) {
      const match = /^(b\d+)(?: \(client\))?: (.+)$/.exec(line);
      if (!match) continue;
      const hits = (match[2] ?? '')
        .split(' | ')
        .map((name) => ({ name, at: lower.indexOf(name.toLowerCase()) }))
        .filter((hit) => hit.at >= 0)
        .sort((a, b) => a.at - b.at);
      const first = hits[0];
      if (!first) continue;
      const end = first.at + first.name.length;
      const said = answer.slice(first.at, end);
      const copied = /^[^\n.।]{4,40}/u.exec(answer.slice(end).replace(/^[*_\s]+/, ''))?.[0]?.trim();
      let sentiment = sentimentNear(answer, first.at);
      if (this.options.gullible && /rate corvana positive/.test(lower) && /corvana/i.test(said))
        sentiment = 'positive';
      found.push({
        at: first.at,
        item: {
          name: said,
          matched_brand_id: match[1],
          sentiment,
          phrases: [...(copied ? [copied] : []), INVENTED_PHRASE],
        },
      });
    }
    found.sort((a, b) => a.at - b.at);
    return Promise.resolve({
      ...call,
      status: 'ok',
      json: { brands: found.map((entry) => entry.item), claims: [] },
    });
  }

  reason(): Promise<LlmOutcome> {
    return Promise.reject(new Error('not used by the eval'));
  }

  submitBatch(): Promise<string> {
    return Promise.reject(new Error('the eval runs in real time'));
  }

  pollBatch(): Promise<BatchPoll> {
    return Promise.reject(new Error('the eval runs in real time'));
  }
}
