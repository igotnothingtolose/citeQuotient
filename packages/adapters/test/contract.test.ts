/**
 * Contract tests on DataForSEO Sandbox responses for all four engines (step 04 section 7). The
 * Sandbox is free but uses the same login, so the founders captured its responses once
 * (`fixtures/dataforseo-sandbox/`, decision S02-01) and CI checks the adapters against those
 * stored responses: the shape of each engine's task_get answer must still parse into the common
 * record. Its content is dummy data ("albert einstein", "pizza"), so only the shape is checked.
 */
import { ENGINES, type Engine } from '@cq/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { adapterFor, ANSWER_STATUSES, type ParsedAnswer } from '../src';
import { readFixtureAnswers, SANDBOX_RAW_DIR, type FixtureAnswer } from './support';

let parsed: Array<FixtureAnswer & { answer: ParsedAnswer }>;

beforeAll(() => {
  parsed = readFixtureAnswers(SANDBOX_RAW_DIR).map((fixture) => ({
    ...fixture,
    answer: adapterFor('dataforseo', fixture.engine).parse(fixture.task),
  }));
});

const tally = (engine: Engine) => {
  const out: Record<string, number> = {};
  for (const p of parsed.filter((x) => x.engine === engine))
    out[p.answer.status] = (out[p.answer.status] ?? 0) + 1;
  return out;
};

describe('DataForSEO Sandbox contract', () => {
  it('has 90 stored Sandbox responses per engine', () => {
    for (const engine of ENGINES) expect(parsed.filter((p) => p.engine === engine)).toHaveLength(90);
  });

  it('parses every response of every engine into the common record', () => {
    for (const { file, answer, engine } of parsed) {
      expect(answer.engine, file).toBe(engine);
      expect(answer.provider, file).toBe('dataforseo');
      expect(ANSWER_STATUSES, file).toContain(answer.status);
      expect(typeof answer.markdown, file).toBe('string');
      expect(Array.isArray(answer.citations), file).toBe(true);
      expect(answer.status_code, file).toBe(20000);
    }
  });

  it('reads the ChatGPT shape: answer, model, check URL', () => {
    expect(tally('chatgpt')).toEqual({ ok: 90 });
    const chatgpt = parsed.filter((p) => p.engine === 'chatgpt');
    expect(chatgpt.every((p) => p.answer.model_label === 'gpt-6')).toBe(true);
    expect(chatgpt.every((p) => p.answer.check_url?.startsWith('https://chatgpt.com/'))).toBe(true);
    expect(chatgpt.every((p) => p.answer.captured_at !== null)).toBe(true);
  });

  it('reads the Gemini shape, and a task with no result as "no answer"', () => {
    // Two stored Sandbox tasks came back with status 20000 and no result at all.
    expect(tally('gemini')).toEqual({ ok: 88, no_answer: 2 });
    const gemini = parsed.filter((p) => p.engine === 'gemini' && p.answer.status === 'ok');
    expect(gemini.every((p) => p.answer.model_label === '4 Hydrogen')).toBe(true);
  });

  it('reads a search without an AI Overview as "no AI Overview", and an unloaded one as an error', () => {
    // The Sandbox posts without `load_async_ai_overview`: 79 searches show an AI Overview that loads
    // after the page (`asynchronous_ai_overview`, no text), 11 show none. Neither is an answer; the
    // real answers in the golden test carry the text because the pipeline always asks for it.
    expect(tally('ai_overview')).toEqual({ error: 79, no_ai_overview: 11 });
    for (const p of parsed.filter((x) => x.engine === 'ai_overview')) {
      expect(p.answer.markdown).toBe('');
      expect(p.answer.citations).toEqual([]);
      if (p.answer.status === 'error') expect(p.answer.status_message).toMatch(/loads after the page/);
    }
  });

  it('reads the AI Mode answer', () => {
    expect(tally('ai_mode')).toEqual({ ok: 90 });
    expect(parsed.filter((p) => p.engine === 'ai_mode').every((p) => p.answer.model_label === null)).toBe(
      true,
    );
  });
});
