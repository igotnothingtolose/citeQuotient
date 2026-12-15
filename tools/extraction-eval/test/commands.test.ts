import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Extraction } from '@cq/extraction';
import { parseCsvRecords } from '@cq/fixture-tools';
import { describe, expect, it } from 'vitest';
import { evalCommand, reviewCommand, sheetsCommand, type Deps } from '../src/commands';
import { readLiveData } from '../src/live';
import { markedText, pickForReview } from '../src/review';
import { injectionFile, readRun, runFile } from '../src/run';
import { EvalSet } from '../src/set';
import { REAL_DIR } from '../src/stored';
import { ReaderModel } from './fake-model';

const set = new EvalSet();
const live = readLiveData(REAL_DIR);
const temp = () => mkdtempSync(path.join(tmpdir(), 'cq-eval-'));

function deps(dir: string, extra: Partial<Deps> = {}): Deps & { lines: string[] } {
  const lines: string[] = [];
  return {
    set,
    live,
    runsDir: path.join(dir, 'runs'),
    labelsDir: path.join(dir, 'labels'),
    reportFile: path.join(dir, 'extraction-accuracy.md'),
    log: (line) => lines.push(line),
    env: {},
    lines,
    ...extra,
  };
}

describe('pnpm extraction:eval', () => {
  it('shows how to use it, and refuses an unknown model', async () => {
    const d = deps(temp());
    expect(await evalCommand([], d)).toBe(2);
    expect(d.lines[0]).toMatch(/--model haiku-5.5\|gemini-2.5-flash-lite/);
    expect(await evalCommand(['--model', 'gpt-5'], d)).toBe(2);
  });

  it('needs the key in the shell and asks nothing without it', async () => {
    const d = deps(temp());
    expect(await evalCommand(['--model', 'gemini-2.5-flash-lite'], d)).toBe(1);
    expect(d.lines.at(-1)).toMatch(/set GEMINI_API_KEY in this shell first/);
  });

  it('asks before spending credit, and spends nothing on anything but "yes"', async () => {
    const dir = temp();
    const model = new ReaderModel();
    const d = deps(dir, { model, confirm: () => Promise.resolve(false) });
    expect(await evalCommand(['--model', 'haiku-5.5', '--limit', '3'], d)).toBe(1);
    expect(d.lines.at(-1)).toBe('Nothing asked.');
    expect(model.requests).toHaveLength(0);
    expect(existsSync(runFile('haiku-5.5', path.join(dir, 'runs')))).toBe(false);
  });

  it('runs the model, then the injection check once, then writes the report; a rerun asks nothing', async () => {
    const dir = temp();
    const model = new ReaderModel();
    const questions: string[] = [];
    const confirm = (question: string) => {
      questions.push(question);
      return Promise.resolve(true);
    };
    const d = deps(dir, { model, confirm });
    const answers = 'A01_chatgpt_r1,A07_gemini_r1,B07_ai_mode_r2,C01_ai_overview_r3';
    expect(await evalCommand(['--model', 'haiku-5.5', '--answers', answers], d)).toBe(0);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatch(
      /Ask Claude Haiku 5\.5 about 4 answers .* about \$0\.00 of API credit\? Type yes/,
    );
    expect(readRun(runFile('haiku-5.5', path.join(dir, 'runs')))).toHaveLength(4);
    expect(existsSync(injectionFile('haiku-5.5', path.join(dir, 'runs')))).toBe(true);
    const calls = model.requests.length;
    expect(calls).toBeGreaterThanOrEqual(6);

    expect(await evalCommand(['--model', 'haiku-5.5', '--answers', answers], d)).toBe(0);
    expect(model.requests.length).toBe(calls);
    expect(questions).toHaveLength(1);

    const report = readFileSync(path.join(dir, 'extraction-accuracy.md'), 'utf8');
    expect(report).toContain('## Claude Haiku 5.5');
    expect(report).toContain('| Claude Haiku 5.5 | 4 of 360 (');
    expect(report).toContain('claude-haiku-5-5');
    expect(report).toContain('| Claude Haiku 5.5 | same brands and labels |');
    expect(report).toMatch(
      /Claude Haiku 5\.5: all \d+ kept phrases and quotes across 4 answers appear word for word/,
    );
    expect(report).toContain('Decision D7: not checked');
  });

  it('scores the labels without calling a model', async () => {
    const dir = temp();
    const model = new ReaderModel();
    const d = deps(dir, { model, confirm: () => Promise.resolve(true) });
    await evalCommand(['--model', 'gemini-2.5-flash-lite', '--answers', 'A01_chatgpt_r1,A01_gemini_r1'], d);
    const calls = model.requests.length;
    const run = set.fromRun(readRun(runFile('gemini-2.5-flash-lite', path.join(dir, 'runs'))));
    const names = (id: string) => (run.get(id)?.brands ?? []).map((brand) => brand.name).join('; ');
    mkdirSync(path.join(dir, 'labels'));
    writeFileSync(
      path.join(dir, 'labels', 'brands.csv'),
      `answer_id,brands,checked\nA01_chatgpt_r1,${names('A01_chatgpt_r1')},yes\nA01_gemini_r1,${names('A01_gemini_r1')},yes\n`,
    );
    expect(await evalCommand(['--score'], d)).toBe(0);
    expect(model.requests.length).toBe(calls);
    const report = readFileSync(path.join(dir, 'extraction-accuracy.md'), 'utf8');
    expect(report).toContain('- Labels: brands checked in 2 of 360 answers; 0 sentiment labels');
    expect(report).toMatch(/\| ChatGPT \| All \| 1 \| 1 \| (\d+)\/\1 = 100\.0% \| (\d+)\/\2 = 100\.0% \|/);
  });

  it('writes the live-check view with the readiness review published by step 02', async () => {
    const d = deps(temp());
    expect(await evalCommand(['--score'], d)).toBe(0);
    const report = readFileSync(d.reportFile ?? '', 'utf8');
    // comparison.csv, as step 02 published it: ChatGPT 33/35 found and 18/19 trusted; Gemini 22/37 and 11/13.
    const published = parseCsvRecords(readFileSync(path.join(REAL_DIR, 'comparison.csv'), 'utf8'));
    expect(published.find((row) => row.surface === 'chatgpt')?.live_brands_found_by_api).toBe('33/35 = 94%');
    expect(report).toContain('| ChatGPT | 33/35 = 94.3% | 33/35 = 94.3% | 18/19 = 94.7% | 18/19 = 94.7% |');
    expect(report).toContain('| Gemini | 22/37 = 59.5% | 22/37 = 59.5% | 11/13 = 84.6% | 11/13 = 84.6% |');
    expect(report).toContain('No model has been run yet');
  });
});

describe('pnpm extraction:sheets', () => {
  it('writes the two sheets and the reading page', async () => {
    const dir = temp();
    const d = deps(dir);
    expect(await sheetsCommand(['--out', dir], d)).toBe(0);
    expect(parseCsvRecords(readFileSync(path.join(dir, 'brand-labels.csv'), 'utf8'))).toHaveLength(360);
    expect(parseCsvRecords(readFileSync(path.join(dir, 'sentiment-labels.csv'), 'utf8'))).toHaveLength(200);
    expect(readFileSync(path.join(dir, 'answers.html'), 'utf8')).toContain('id="C10_ai_mode_r3"');
  });
});

describe('pnpm extraction:review', () => {
  it('picks 10 answers at random, at least 3 in Hindi or Hinglish, the same for the same seed', () => {
    const picked = pickForReview(set.answers, 10, 42);
    expect(picked).toHaveLength(10);
    expect(picked.filter((answer) => answer.language !== 'en').length).toBeGreaterThanOrEqual(3);
    expect(pickForReview(set.answers, 10, 42)).toEqual(picked);
  });

  it('shows the alias stage before any run, and says which run it shows after one', async () => {
    const dir = temp();
    const out = path.join(dir, 'review.html');
    const d = deps(dir, { random: () => 0.5 });
    expect(await reviewCommand(['--out', out], d)).toBe(0);
    let page = readFileSync(out, 'utf8');
    expect(page).toContain(
      'Extractions from the alias stage alone (no model run yet). Random sample, seed 500000',
    );
    expect(page.match(/<section id=/g)).toHaveLength(10);

    expect(await reviewCommand(['--model', 'haiku-5.5', '--out', out], d)).toBe(1);
    expect(d.lines.at(-1)).toMatch(/has no run yet/);

    await evalCommand(['--model', 'haiku-5.5', '--answers', 'A07_chatgpt_r1,A08_gemini_r2'], {
      ...d,
      model: new ReaderModel(),
      confirm: () => Promise.resolve(true),
    });
    expect(await reviewCommand(['--out', out], d)).toBe(0);
    page = readFileSync(out, 'utf8');
    expect(page).toContain('Extractions from Claude Haiku 5.5');
    expect(page.match(/<section id=/g)).toHaveLength(2);
    expect(page).toContain('complete: claude-haiku-5-5');
  });

  it('escapes answer text and marks each mention', () => {
    const text = 'Try <script>alert(1)</script> Corvana & PipeLoop.';
    const extraction = {
      brands: [
        {
          name: 'Corvana',
          role: 'client',
          position: 1,
          foundBy: 'alias',
          spans: [{ alias: 'Corvana', start: text.indexOf('Corvana'), end: text.indexOf('Corvana') + 7 }],
        },
      ],
      review: [],
    } as unknown as Extraction;
    const html = markedText(text, extraction);
    expect(html).toBe(
      'Try &lt;script&gt;alert(1)&lt;/script&gt; <mark class="client" title="1. Corvana (client, alias)">Corvana</mark> &amp; PipeLoop.',
    );
  });
});
