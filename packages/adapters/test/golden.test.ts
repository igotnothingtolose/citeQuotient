/**
 * Golden tests: the 360 real DataForSEO answers of 4 December 2026 through the four adapters
 * (step 04 section 7). Two kinds of check:
 *
 * 1. The readiness review's field profile, count by count.
 * 2. `run_test.py` itself: for every answer, the adapter's citations, searched domains, fan-out
 *    queries, model and capture time give exactly what the Python script wrote in results.csv
 *    (WK-07). results.csv was rebuilt by Python 3.12 byte for byte on 14 December 2026 (step 02).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ENGINES, type Engine } from '@cq/core';
import { parseCsvRecords } from '@cq/fixture-tools';
import { beforeAll, describe, expect, it } from 'vitest';
import { adapterFor, citationLabel, type ParsedAnswer } from '../src';
import { readFixtureAnswers, REAL_DIR, REAL_RAW_DIR, type FixtureAnswer } from './support';

interface Parsed extends FixtureAnswer {
  readonly answer: ParsedAnswer;
}

let parsed: Parsed[];
const byEngine = (engine: Engine) => parsed.filter((p) => p.engine === engine);
const count = (engine: Engine, test: (answer: ParsedAnswer) => boolean) =>
  byEngine(engine).filter((p) => test(p.answer)).length;

beforeAll(() => {
  parsed = readFixtureAnswers(REAL_RAW_DIR).map((fixture) => ({
    ...fixture,
    answer: adapterFor('dataforseo', fixture.engine).parse(fixture.task),
  }));
});

describe('the field profile of the 360 stored answers', () => {
  it('parses 90 answers per engine, every one ok', () => {
    expect(parsed).toHaveLength(360);
    for (const engine of ENGINES) {
      expect(byEngine(engine)).toHaveLength(90);
      expect(count(engine, (a) => a.status === 'ok')).toBe(90);
      expect(count(engine, (a) => a.engine === engine && a.provider === 'dataforseo')).toBe(90);
    }
  });

  it('finds sources on 82 ChatGPT, 68 Gemini, 88 AI Overviews and 89 AI Mode answers', () => {
    const withSources = (engine: Engine) => count(engine, (a) => a.citations.length > 0);
    expect(withSources('chatgpt')).toBe(82);
    expect(withSources('gemini')).toBe(68);
    expect(withSources('ai_overview')).toBe(88);
    expect(withSources('ai_mode')).toBe(89);
  });

  it('keeps fan-out queries and the check URL on all 90 ChatGPT answers', () => {
    expect(count('chatgpt', (a) => a.fanout_queries.length > 0)).toBe(90);
    expect(count('chatgpt', (a) => a.check_url !== null)).toBe(90);
  });

  it("keeps ChatGPT's brand entities on 88 answers and local businesses on 28", () => {
    expect(count('chatgpt', (a) => a.provider_brand_entities.length > 0)).toBe(88);
    expect(count('chatgpt', (a) => a.local_businesses.length > 0)).toBe(28);
    // ChatGPT-only fields stay empty on every other engine.
    for (const engine of ['gemini', 'ai_overview', 'ai_mode'] as const) {
      expect(
        count(
          engine,
          (a) =>
            a.fanout_queries.length +
              a.provider_brand_entities.length +
              a.local_businesses.length +
              a.searched_domains.length >
            0,
        ),
      ).toBe(0);
    }
  });

  it('finds an AI Overview in all 90 AI Overview answers', () => {
    expect(count('ai_overview', (a) => a.status === 'ok' && a.markdown.length > 0)).toBe(90);
  });

  it('marks Google Business Profiles: 15.5% of AI Overview references and 38.2% of AI Mode references', () => {
    // The review rounds these to "about 18%" and "38%". Pooled over every reference in the raw
    // files (before duplicates are dropped), the stored answers give 238 of 1,532 for AI Overviews
    // (15.5%) and 239 of 626 for AI Mode (38.2%). The 18% is not reproduced by any count over these
    // files: averaged per answer it is 20.4%, and after dropping repeated links 15.3%. The test pins
    // the counts the files give, so a change in the parsing shows up here.
    const raw = (engine: Engine) => {
      let references = 0;
      let profiles = 0;
      for (const { task } of byEngine(engine)) {
        const items = ((task.result?.[0] as { items?: unknown[] } | undefined)?.items ?? []) as Array<{
          type?: string;
          references?: Array<{ domain?: string; title?: string }>;
          items?: Array<{ references?: Array<{ domain?: string; title?: string }> }>;
        }>;
        for (const item of items.filter((i) => i.type === 'ai_overview')) {
          const refs = [...(item.references ?? []), ...(item.items ?? []).flatMap((s) => s.references ?? [])];
          references += refs.length;
          profiles += refs.filter((r) => {
            const domain = (r.domain ?? '').toLowerCase().replace(/^www\./, '');
            return (domain === 'google.com' || domain === '') && (r.title ?? '').trim() !== '';
          }).length;
        }
      }
      return { references, profiles };
    };
    expect(raw('ai_overview')).toEqual({ references: 1532, profiles: 238 });
    expect(raw('ai_mode')).toEqual({ references: 626, profiles: 239 });

    // The adapters' citations drop repeated links; the profiles are still marked as profiles.
    const kinds = (engine: Engine) => {
      const all = byEngine(engine).flatMap((p) => p.answer.citations);
      return { citations: all.length, profiles: all.filter((c) => c.kind === 'business_profile').length };
    };
    expect(kinds('ai_overview')).toEqual({ citations: 596, profiles: 91 });
    expect(kinds('ai_mode')).toEqual({ citations: 261, profiles: 110 });
    // ChatGPT cites two Google Maps listings once (A05, run 3); Gemini cites none.
    expect(kinds('chatgpt').profiles).toBe(2);
    expect(kinds('gemini').profiles).toBe(0);
  });

  it('stores one ChatGPT model label (gpt-6), two Gemini labels (79 and 11) and none for Google', () => {
    const labels = (engine: Engine) => {
      const tally = new Map<string | null, number>();
      for (const { answer } of byEngine(engine))
        tally.set(answer.model_label, (tally.get(answer.model_label) ?? 0) + 1);
      return Object.fromEntries([...tally].map(([label, n]) => [String(label), n]));
    };
    expect(labels('chatgpt')).toEqual({ 'gpt-6': 90 });
    expect(labels('gemini')).toEqual({ '4 Hydrogen': 79, '3.5 Flash-Lite': 11 });
    // DataForSEO returns no model for the Google engines; the label is left empty, never guessed.
    expect(labels('ai_overview')).toEqual({ null: 90 });
    expect(labels('ai_mode')).toEqual({ null: 90 });
  });

  it('keeps the capture time, prompt, location and language of every answer', () => {
    for (const { answer, task } of parsed) {
      expect(answer.captured_at).toMatch(/^2026-12-04T\d{2}:\d{2}:\d{2}\.000Z$/);
      expect(answer.prompt_text).toBe((task.data as { keyword: string }).keyword);
      expect(answer.location_code).toBe((task.data as { location_code: number }).location_code);
      expect(answer.language_code).toBe('en');
      expect(answer.device).toBe('desktop');
    }
  });

  it('numbers citations from 1 in the order the answer lists them', () => {
    for (const { answer } of parsed) {
      expect(answer.citations.map((c) => c.position)).toEqual(answer.citations.map((_, i) => i + 1));
      for (const citation of answer.citations) {
        if (citation.kind === 'website') expect(citation.domain).toMatch(/^(?!www\.)[a-z0-9.-]+$/);
        else expect(citation.title).toBeTruthy();
      }
    }
  });
});

describe('the adapters against run_test.py (results.csv)', () => {
  let rows: Map<string, Record<string, string>>;

  beforeAll(() => {
    const csv = readFileSync(path.join(REAL_DIR, 'results.csv'), 'utf8');
    rows = new Map(parseCsvRecords(csv).map((row) => [row.file ?? '', row]));
    expect(rows.size).toBe(360);
  });

  const split = (value: string | undefined) => (value ? value.split('; ') : []);

  it('cites the same sources, in the same order, for every answer', () => {
    for (const { file, answer } of parsed) {
      const labels = [...new Set(answer.citations.map(citationLabel))];
      expect(labels, file).toEqual(split(rows.get(file)?.cited_sources));
    }
  });

  it('reads the same searched domains and fan-out queries', () => {
    for (const { file, answer } of parsed) {
      expect(answer.searched_domains, file).toEqual(split(rows.get(file)?.searched_domains));
      expect(answer.fanout_queries.join('; '), file).toBe(rows.get(file)?.fan_out_queries ?? '');
    }
  });

  it('reads the same answer text, model and capture time', () => {
    for (const { file, answer, task } of parsed) {
      const row = rows.get(file)!;
      expect(Array.from(answer.markdown).length, file).toBe(Number(row.answer_chars));
      expect(answer.model_label ?? '', file).toBe(row.model);
      const datetime = (task.result?.[0] as { datetime: string }).datetime;
      expect(datetime, file).toBe(row.captured_at);
    }
  });
});
