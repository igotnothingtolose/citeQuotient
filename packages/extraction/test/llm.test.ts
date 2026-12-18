import { describe, expect, it } from 'vitest';
import {
  AnthropicModel,
  classifyDomains,
  costMicros,
  createExtractionModel,
  EXTRACTION_SCHEMA,
  GeminiHttpError,
  GeminiModel,
  type JsonRequest,
  type LlmOutcome,
} from '../src';

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
}

/** A fake transport: answers by URL and records every request. Nothing leaves the machine. */
function fakeFetch(
  route: (url: string, method: string, body: unknown) => { status?: number; body: unknown },
) {
  const seen: Seen[] = [];
  const transport = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const raw = typeof init?.body === 'string' ? init.body : null;
    const body = raw === null ? null : (JSON.parse(raw) as unknown);
    seen.push({ url, method, headers: new Headers(init?.headers), body });
    const reply = route(url, method, body);
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    return Promise.resolve(
      new Response(text, {
        status: reply.status ?? 200,
        headers: { 'content-type': 'application/json', 'request-id': 'req_test' },
      }),
    );
  };
  return { fetch: transport, seen };
}

const REQUEST: JsonRequest = {
  instructions: 'Fixed instructions.',
  context: 'Tracked brands: b1 (client): Corvana',
  input: '<answer>\nCorvana is a good CRM.\n</answer>',
  schema: EXTRACTION_SCHEMA,
  maxOutputTokens: 4096,
};
const OUTPUT = {
  brands: [{ name: 'Corvana', matched_brand_id: 'b1', sentiment: 'positive', phrases: ['a good CRM'] }],
  claims: [],
};

function claudeMessage(text: string, stop = 'end_turn') {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text },
    ],
    stop_reason: stop,
    stop_sequence: null,
    usage: {
      input_tokens: 400,
      output_tokens: 300,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 0,
      output_tokens_details: { thinking_tokens: 40 },
    },
  };
}

describe('AnthropicModel', () => {
  it('sends structured output with cached instructions and context, no tools, the answer as the user turn', async () => {
    const transport = fakeFetch(() => ({ body: claudeMessage(JSON.stringify(OUTPUT)) }));
    const model = new AnthropicModel({ apiKey: 'test-key', fetch: transport.fetch, now: () => 1000 });
    const outcome = await model.extract(REQUEST);

    expect(outcome).toMatchObject({
      status: 'ok',
      json: OUTPUT,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      timing: 'realtime',
    });
    expect(outcome.usage).toEqual({
      inputTokens: 400,
      outputTokens: 300,
      cacheReadTokens: 1000,
      cacheWriteTokens: 0,
      thinkingTokens: 40,
    });
    // 400 x 0.10 + 300 x 0.50 + 1000 x 0.01 = 200 millionths of a dollar.
    expect(outcome.costMicros).toBe(200);

    const [request] = transport.seen;
    expect(request?.url).toBe('https://api.anthropic.com/v1/messages');
    // The key given, never credentials found on the machine.
    expect(request?.headers.get('authorization')).toBe('Bearer test-key');
    const body = request?.body as Record<string, unknown>;
    expect(body).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 4096,
      system: [
        { type: 'text', text: 'Fixed instructions.', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'Tracked brands: b1 (client): Corvana', cache_control: { type: 'ephemeral' } },
      ],
      messages: [{ role: 'user', content: '<answer>\nCorvana is a good CRM.\n</answer>' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: EXTRACTION_SCHEMA } },
    });
    expect(body).not.toHaveProperty('tools');
  });

  it('gives a call somebody waits for its own time limit, its retries included (step 10)', async () => {
    const silent: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    const started = Date.now();
    await expect(
      new AnthropicModel({ apiKey: 'k', fetch: silent }).extract({ ...REQUEST, timeoutMs: 40 }),
    ).rejects.toThrow();
    await expect(
      new GeminiModel({ apiKey: 'k', fetch: silent }).extract({ ...REQUEST, timeoutMs: 40 }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('reports cut-off, refused and non-JSON output as invalid', async () => {
    for (const [text, stop, reason] of [
      ['{"brands": [', 'max_tokens', 'stopped: max_tokens'],
      ['', 'refusal', 'stopped: refusal'],
      ['Here are the brands: Corvana', 'end_turn', 'output is not valid JSON'],
    ] as const) {
      const transport = fakeFetch(() => ({ body: claudeMessage(text, stop) }));
      const outcome = await new AnthropicModel({ apiKey: 'k', fetch: transport.fetch }).extract(REQUEST);
      expect(outcome).toMatchObject({ status: 'invalid', reason });
      expect(outcome.costMicros).toBe(200);
    }
  });

  it('runs Sonnet-class work on Claude Sonnet 5.5', async () => {
    const transport = fakeFetch(() => ({ body: { ...claudeMessage('{}'), model: 'claude-sonnet-5-5' } }));
    const outcome = await new AnthropicModel({ apiKey: 'k', fetch: transport.fetch }).reason(REQUEST);
    expect((transport.seen[0]?.body as { model: string; output_config: unknown }).model).toBe(
      'claude-sonnet-5-5',
    );
    expect((transport.seen[0]?.body as { output_config: { effort: string } }).output_config.effort).toBe(
      'medium',
    );
    // 400 x 2 + 300 x 10 + 1000 x 0.10 = 3,900.
    expect(outcome.costMicros).toBe(3900);
  });

  it('submits a batch and reads its results at half price', async () => {
    const batch = {
      id: 'msgbatch_test',
      type: 'message_batch',
      processing_status: 'in_progress',
      request_counts: { processing: 2, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
      results_url: null,
      created_at: '2026-12-15T00:00:00Z',
      expires_at: '2026-12-16T00:00:00Z',
      ended_at: null,
      archived_at: null,
      cancel_initiated_at: null,
    };
    let ended = false;
    const transport = fakeFetch((url, method) => {
      if (method === 'POST') return { body: batch };
      if (url.endsWith('/results')) {
        const lines = [
          { custom_id: 'r1', result: { type: 'succeeded', message: claudeMessage(JSON.stringify(OUTPUT)) } },
          {
            custom_id: 'r2',
            result: {
              type: 'errored',
              error: { type: 'error', error: { type: 'overloaded_error', message: 'x' } },
            },
          },
        ];
        return { body: lines.map((line) => JSON.stringify(line)).join('\n') };
      }
      return {
        body: ended
          ? {
              ...batch,
              processing_status: 'ended',
              results_url: 'https://api.anthropic.com/v1/messages/batches/msgbatch_test/results',
            }
          : batch,
      };
    });
    const model = new AnthropicModel({ apiKey: 'k', fetch: transport.fetch });
    const id = await model.submitBatch([
      { id: 'r1', request: REQUEST },
      { id: 'r2', request: REQUEST },
    ]);
    expect(id).toBe('msgbatch_test');
    const submitted = transport.seen[0]?.body as {
      requests: { custom_id: string; params: { output_config: unknown } }[];
    };
    expect(submitted.requests.map((item) => item.custom_id)).toEqual(['r1', 'r2']);
    expect(submitted.requests[0]?.params.output_config).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: EXTRACTION_SCHEMA },
    });

    expect(await model.pollBatch(id)).toEqual({ status: 'running' });
    ended = true;
    const poll = await model.pollBatch(id);
    if (poll.status !== 'ended') throw new Error('batch should have ended');
    expect(poll.results.get('r1')).toMatchObject({
      status: 'ok',
      timing: 'batch',
      costMicros: 100,
      latencyMs: null,
    });
    expect(poll.results.get('r2')).toEqual({ status: 'failed', reason: 'errored: overloaded_error' });
  });

  it('refuses bad batch ids and an empty key', async () => {
    const model = new AnthropicModel({ apiKey: 'k', fetch: fakeFetch(() => ({ body: {} })).fetch });
    await expect(model.submitBatch([{ id: 'answer 1', request: REQUEST }])).rejects.toThrow(
      /letters, digits/,
    );
    await expect(model.submitBatch([])).rejects.toThrow(/at least one/);
    expect(() => new AnthropicModel({ apiKey: ' ' })).toThrow(/ANTHROPIC_API_KEY/);
  });
});

function geminiResponse(text: string, finishReason = 'STOP') {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason }],
    usageMetadata: {
      promptTokenCount: 1400,
      candidatesTokenCount: 250,
      cachedContentTokenCount: 1000,
      thoughtsTokenCount: 0,
    },
    modelVersion: 'gemini-2.5-flash-lite',
  };
}

describe('GeminiModel', () => {
  it('sends JSON output against the schema with the key in a header, never the URL', async () => {
    const transport = fakeFetch(() => ({ body: geminiResponse(JSON.stringify(OUTPUT)) }));
    const outcome = await new GeminiModel({ apiKey: 'gem-key', fetch: transport.fetch }).extract(REQUEST);
    expect(outcome).toMatchObject({
      status: 'ok',
      json: OUTPUT,
      provider: 'google',
      model: 'gemini-2.5-flash-lite',
    });
    expect(outcome.usage).toEqual({
      inputTokens: 400,
      outputTokens: 250,
      cacheReadTokens: 1000,
      cacheWriteTokens: 0,
      thinkingTokens: 0,
    });
    // 400 x 0.10 + 250 x 0.40 + 1000 x 0.01 = 150.
    expect(outcome.costMicros).toBe(150);

    const [request] = transport.seen;
    expect(request?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent',
    );
    expect(request?.url).not.toContain('gem-key');
    expect(request?.headers.get('x-goog-api-key')).toBe('gem-key');
    expect(request?.body).toEqual({
      systemInstruction: { parts: [{ text: 'Fixed instructions.\n\nTracked brands: b1 (client): Corvana' }] },
      contents: [{ role: 'user', parts: [{ text: '<answer>\nCorvana is a good CRM.\n</answer>' }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: EXTRACTION_SCHEMA,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
  });

  it('reports truncated or blocked output as invalid and API errors as errors', async () => {
    const cut = await new GeminiModel({
      apiKey: 'k',
      fetch: fakeFetch(() => ({ body: geminiResponse('{"brands"', 'MAX_TOKENS') })).fetch,
    }).extract(REQUEST);
    expect(cut).toMatchObject({ status: 'invalid', reason: 'stopped: MAX_TOKENS' });
    const blocked = await new GeminiModel({
      apiKey: 'k',
      fetch: fakeFetch(() => ({ body: { promptFeedback: { blockReason: 'SAFETY' } } })).fetch,
    }).extract(REQUEST);
    expect(blocked).toMatchObject({ status: 'invalid', reason: 'blocked: SAFETY' });

    const limited = new GeminiModel({
      apiKey: 'k',
      fetch: fakeFetch(() => ({
        status: 429,
        body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } },
      })).fetch,
    });
    const error = await limited.extract(REQUEST).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GeminiHttpError);
    expect((error as GeminiHttpError).retryable).toBe(true);
    expect((error as GeminiHttpError).message).toBe('Gemini API 429 RESOURCE_EXHAUSTED');
  });

  it('leaves Sonnet-class work to Claude', async () => {
    await expect(
      new GeminiModel({ apiKey: 'k', fetch: fakeFetch(() => ({ body: {} })).fetch }).reason(),
    ).rejects.toThrow(/R-12/);
  });

  it('submits an inline batch and matches results by key, or by position when the key is not echoed', async () => {
    let state = 'BATCH_STATE_PENDING';
    const transport = fakeFetch((url, method) => {
      if (method === 'POST') return { body: { name: 'batches/abc', metadata: { state } } };
      return {
        body: {
          name: 'batches/abc',
          metadata: { state },
          done: state !== 'BATCH_STATE_PENDING',
          response: {
            inlinedResponses: {
              inlinedResponses: [
                { response: geminiResponse(JSON.stringify(OUTPUT)), metadata: { key: 'r1' } },
                { error: { message: 'internal', code: 500 } },
              ],
            },
          },
        },
      };
    });
    const model = new GeminiModel({ apiKey: 'k', fetch: transport.fetch });
    const id = await model.submitBatch([
      { id: 'r1', request: REQUEST },
      { id: 'r2', request: REQUEST },
    ]);
    expect(id).toBe('batches/abc');
    expect(transport.seen[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:batchGenerateContent',
    );
    const submitted = transport.seen[0]?.body as {
      batch: { input_config: { requests: { requests: { metadata: { key: string } }[] } } };
    };
    expect(submitted.batch.input_config.requests.requests.map((item) => item.metadata.key)).toEqual([
      'r1',
      'r2',
    ]);

    expect(await model.pollBatch(id)).toEqual({ status: 'running' });
    state = 'JOB_STATE_SUCCEEDED';
    const poll = await new GeminiModel({ apiKey: 'k', fetch: transport.fetch }).pollBatch(id, ['r1', 'r2']);
    if (poll.status !== 'ended') throw new Error('batch should have ended');
    // Batch prices: 400 x 0.05 + 250 x 0.20 + 1000 x 0.01 = 80.
    expect(poll.results.get('r1')).toMatchObject({ status: 'ok', timing: 'batch', costMicros: 80 });
    expect(poll.results.get('r2')).toEqual({ status: 'failed', reason: 'internal' });

    state = 'JOB_STATE_EXPIRED';
    const expired = await model.pollBatch(id);
    expect(expired).toEqual({
      status: 'ended',
      results: new Map([
        ['r1', { status: 'failed', reason: 'batch job_state_expired' }],
        ['r2', { status: 'failed', reason: 'batch job_state_expired' }],
      ]),
    });
  });
});

describe('prices and configuration', () => {
  const usage = {
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 800,
    cacheWriteTokens: 1200,
    thinkingTokens: 0,
  };

  it('prices calls in millionths of a dollar, halving batch calls', () => {
    // 1000 x 0.10 + 500 x 0.50 + 800 x 0.01 + 1200 x 0.125 = 508.
    expect(costMicros('claude-haiku-5-5', 'claude-haiku-5-5', 'realtime', usage)).toBe(508);
    expect(costMicros('claude-haiku-5-5', 'claude-haiku-5-5', 'batch', usage)).toBe(254);
    expect(costMicros('gemini-2.5-flash-lite', 'gemini-2.5-flash-lite', 'realtime', usage)).toBe(308);
    // A label the table does not know is priced as the model asked for.
    expect(costMicros('gemini-2.5-flash-lite-001', 'gemini-2.5-flash-lite', 'batch', usage)).toBe(158);
    expect(() => costMicros('unknown', 'unknown', 'realtime', usage)).toThrow(/no prices/);
  });

  it("uses Haiku's long-prompt rate card above 100,000 tokens", () => {
    const long = {
      inputTokens: 100_001,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      thinkingTokens: 0,
    };
    expect(costMicros('claude-haiku-5-5', 'claude-haiku-5-5', 'realtime', long)).toBe(50_001);
  });

  it('builds the configured model only when its key is set', () => {
    expect(createExtractionModel('haiku-5.5', {})).toBeNull();
    expect(createExtractionModel('gemini-2.5-flash-lite', { anthropicApiKey: 'k' })).toBeNull();
    expect(createExtractionModel('haiku-5.5', { anthropicApiKey: 'k' })?.model).toBe('claude-haiku-5-5');
    expect(createExtractionModel('gemini-2.5-flash-lite', { geminiApiKey: 'k' })?.model).toBe(
      'gemini-2.5-flash-lite',
    );
  });
});

describe('classifyDomains (F3-12)', () => {
  it('learns each unseen site once, ignoring domains it was not asked about', async () => {
    const requests: JsonRequest[] = [];
    const model = {
      provider: 'anthropic' as const,
      model: 'claude-haiku-5-5',
      extract(request: JsonRequest): Promise<LlmOutcome> {
        requests.push(request);
        return Promise.resolve({
          status: 'ok',
          json: {
            domains: [
              { domain: 'BestCrmGuide.in', kind: 'review_site' },
              { domain: 'forumcrm.in', kind: 'community' },
              { domain: 'corvana-blog.com', kind: 'other' },
              { domain: 'not-asked.com', kind: 'news' },
            ],
          },
          provider: 'anthropic',
          model: 'claude-haiku-5-5',
          timing: 'realtime',
          usage: {
            inputTokens: 300,
            outputTokens: 120,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            thinkingTokens: 0,
          },
          costMicros: 90,
          latencyMs: 500,
        });
      },
      reason: () => Promise.reject(new Error('unused')),
      submitBatch: () => Promise.reject(new Error('unused')),
      pollBatch: () => Promise.reject(new Error('unused')),
    };
    const result = await classifyDomains(model, [
      'bestcrmguide.in',
      'forumcrm.in',
      'corvana-blog.com',
      'bestcrmguide.in',
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.input).toBe('bestcrmguide.in\ncorvana-blog.com\nforumcrm.in');
    expect(Object.fromEntries(result.learned)).toEqual({
      'bestcrmguide.in': { class: 'third_party', subtype: 'review_site' },
      'forumcrm.in': { class: 'community' },
      'corvana-blog.com': { class: 'third_party', subtype: null },
    });
    expect(result.calls.map((call) => call.costMicros)).toEqual([90]);
  });
});
