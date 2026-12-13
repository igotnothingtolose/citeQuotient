import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answersPerEngine } from '../src';

describe('answersPerEngine', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('counts answer files per engine and ignores anything else', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'cq-answers-'));
    for (const name of [
      'A01_chatgpt_r1.json',
      'A01_chatgpt_r2.json',
      'B10_ai_mode_r3.json',
      'notes.txt',
      'A01_perplexity_r1.json',
    ]) {
      writeFileSync(path.join(dir, name), '{}');
    }
    expect(answersPerEngine(dir)).toEqual({ chatgpt: 2, gemini: 0, ai_overview: 0, ai_mode: 1 });
  });
});
