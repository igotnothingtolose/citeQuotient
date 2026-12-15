import { describe, expect, it } from 'vitest';
import {
  SMOKE_COST_MICROS,
  type EngineResult,
  SMOKE_TASKS,
  progressLine,
  smokeDone,
  smokeReport,
  type SmokeRun,
  type SmokeStatus,
} from '../src/smoke/smoke';

const run: SmokeRun = {
  startedAt: new Date('2026-12-15T09:00:00Z'),
  checkIds: ['a', 'b', 'c', 'd'],
  taskIds: Array.from({ length: 24 }, (_, i) => `t${i}`),
  newTasks: 24,
  links: 48,
};

const engine = (answers: number, noAnswer = 0): EngineResult => ({
  answers,
  statuses: { ok: answers - noAnswer, no_answer: noAnswer, no_ai_overview: 0, error: 0 },
  models: { 'model-x': answers },
});

const status = (overrides: Partial<SmokeStatus> = {}): SmokeStatus => ({
  checks: { complete: 3, partial: 1, open: 0 },
  tasks: { pending: 0, posting: 0, posted: 0, collected: 23, failed: 1 },
  pingbacks: 20,
  costMicros: 28_800,
  links: { total: 48, answered: 46 },
  engines: { chatgpt: engine(6), gemini: engine(6, 1), ai_overview: engine(5), ai_mode: engine(6) },
  samples: [],
  ...overrides,
});

describe('the smoke’s plan and report', () => {
  it('asks for 2 prompts x 4 engines x 3 runs: 24 tasks, $0.0288 at the standard price', () => {
    expect(SMOKE_TASKS).toBe(24);
    expect(SMOKE_COST_MICROS).toBe(28_800);
  });

  it('is done when no check is open, partial ones included', () => {
    expect(smokeDone(status())).toBe(true);
    expect(smokeDone(status({ checks: { complete: 3, partial: 0, open: 1 } }))).toBe(false);
  });

  it('reports partial checks, failed tasks and "no answer" in words, never as zeros', () => {
    const report = smokeReport(status(), run, new Date('2026-12-15T09:42:20Z'));
    expect(report[0]).toBe('Every check closed in about 42 min: 3 complete, 1 partial.');
    expect(report).toContain('  gemini: 6 answers (5 ok, 1 no answer); model model-x (6).');
    expect(report).toContain('  ai_overview: 5 answers (5 ok); model model-x (5).');
    expect(report.some((line) => line.startsWith('Open these raw files'))).toBe(false);
    expect(progressLine(status())).toBe(
      'Tasks: 0 waiting to post, 0 posted, 23 collected (20 after a pingback), 1 failed. ' +
        'Checks: 4 of 4 closed. Links answered: 46 of 48.',
    );
  });

  it('says plainly when nothing is collected yet, rather than counting zeros', () => {
    const empty = status({
      checks: { complete: 0, partial: 0, open: 4 },
      tasks: { pending: 24, posting: 0, posted: 0, collected: 0, failed: 0 },
      pingbacks: 0,
      engines: { chatgpt: engine(0), gemini: engine(0), ai_overview: engine(0), ai_mode: engine(0) },
    });
    const report = smokeReport(empty, run, new Date('2026-12-15T09:30:00Z'));
    expect(report[0]).toBe(
      'Stopped watching after about 30 min with 4 checks still open; the worker carries on.',
    );
    expect(report[2]).toBe('No task collected yet.');
    expect(report).toContain('  chatgpt: no answer stored yet.');
  });

  it('says when the tasks were shared with an earlier smoke in the same hour', () => {
    const report = smokeReport(status(), { ...run, newTasks: 0 }, run.startedAt);
    expect(report[1]).toBe(
      '24 DataForSEO tasks served 48 links (0 created by this smoke). Cost recorded: $0.0288.',
    );
  });
});
