import { describe, expect, it } from 'vitest';
import { auditLine, auditLog, fetchAuditLog, gapWords } from '../../lib/admin/audits';
import type { AdminAuditRow } from '../../lib/supabase/database';
import { fakeDb } from '../workspaces/fake-db';

/*
 * The founders' log of instant audits on /admin (step 10 section 8; F1-18; Gate 1): times, engines,
 * answers asked for again, and the real cost beside the plan.
 */

const STARTED = '2026-12-18T10:00:00Z';

function row(overrides: Partial<AdminAuditRow> = {}): AdminAuditRow {
  return {
    id: '7a2b3c4d-0000-4000-8000-000000000001',
    workspace_name: 'Northlight Digital',
    domain: 'corvana.com',
    brand_name: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    questions: 20,
    state: 'published',
    failure: null,
    created_at: STARTED,
    started_at: STARTED,
    published_at: '2026-12-18T10:07:42Z',
    timing: {
      drafted: 24,
      site: 31,
      submitted: 33,
      live: 360,
      live_done: 395,
      closed: 400,
      extracted: 410,
      pages: 432,
      scored: 455,
      published: 462,
      pdf: 470,
      engines: {
        chatgpt: { requested: 60, answered: 60, median: 70, last: 185, live: 0 },
        ai_mode: { requested: 60, answered: 56, median: 95, last: 398, live: 9 },
      },
    },
    answers_requested: 240,
    answers_returned: 236,
    cost_micros: 730_000,
    model_micros: 134_000,
    currency: 'USD',
    pdf_bytes: 640_000,
    ...overrides,
  };
}

describe('one audit in the log', () => {
  it('says how long it took, stage by stage and engine by engine, and what it cost beside its plan', () => {
    expect(auditLine(row())).toEqual({
      id: '7a2b3c4d-0000-4000-8000-000000000001',
      brand: 'Corvana CRM',
      domain: 'corvana.com',
      workspace: 'Northlight Digital',
      setting: 'India · English · 20 questions',
      at: STARTED,
      state: 'Published',
      published: true,
      took: { words: '7m 42s', inTime: true },
      stages: [
        'questions drafted 24s',
        'site read 31s',
        'engines asked 33s',
        'missing answers asked again 6m 00s',
        'answers closed 6m 40s',
        'answers read 6m 50s',
        'pages checked 7m 12s',
        'scored 7m 35s',
        'published 7m 42s',
        'PDF printed 7m 50s',
      ],
      answers: '236 of 240 answers',
      again: 9,
      engines: [
        'ChatGPT: 60 of 60, half within 1m 10s, the last at 3m 05s',
        'AI Mode: 56 of 60, half within 1m 35s, the last at 6m 38s, 9 asked again',
      ],
      cost: { words: '$0.73', gap: '4% under plan', close: true, data: '$0.60' },
    });
  });

  it('marks one that took longer than 10 minutes, or cost more than 15% off its plan', () => {
    const slow = auditLine(row({ timing: { published: 640 }, cost_micros: 1_145_000 }));
    expect(slow.took).toEqual({ words: '10m 40s', inTime: false });
    expect(slow.cost).toMatchObject({ words: '$1.15', gap: '50% over plan', close: false });
    // 25 questions are planned to cost more.
    expect(auditLine(row({ questions: 25, cost_micros: 930_000 })).cost?.gap).toBe('1% under plan');
    expect(gapWords(0.004)).toBe('as planned');
    expect(gapWords(-0.004)).toBe('as planned');
  });

  it('counts no drafting time for questions that were checked first, nor a PDF printed again later', () => {
    const checked = row({ created_at: '2026-12-18T09:20:00Z' });
    const { stages, at } = auditLine({ ...checked, timing: { ...checked.timing, pdf: 90_000 } });
    expect(at).toBe(STARTED);
    expect(stages[0]).toBe('engines asked 33s');
    expect(stages.at(-1)).toBe('published 7m 42s');
  });

  it('says where one stands that has no link: waiting, running, or why it stopped', () => {
    const unfinished = {
      published_at: null,
      timing: {},
      answers_requested: null,
      answers_returned: null,
      // As the database has it until an audit ends.
      cost_micros: 0,
      model_micros: 30_000,
    };
    expect(auditLine(row({ ...unfinished, state: 'review', started_at: null }))).toMatchObject({
      state: 'Questions to check, not run yet',
      took: null,
      stages: [],
      answers: null,
      engines: [],
      cost: null,
    });
    expect(auditLine(row({ ...unfinished, state: 'collecting', timing: { submitted: 30 } }))).toMatchObject({
      state: 'Collecting answers',
      took: null,
      stages: ['engines asked 30s'],
      cost: null,
    });
    expect(auditLine(row({ state: 'failed', failure: 'answers', cost_micros: 210_000 }))).toMatchObject({
      state: 'Did not finish: too few answers came back',
      took: null,
      cost: { words: '$0.21', gap: 'stopped early', close: true },
    });
    expect(auditLine(row({ state: 'failed', failure: 'something new' })).state).toBe(
      'Did not finish: an error on our side',
    );
  });
});

describe('the audits together (Gate 1)', () => {
  it('counts only the published ones', () => {
    const log = auditLog([
      row(),
      row({ timing: { published: 640 }, cost_micros: 1_000_000 }),
      row({ state: 'failed', failure: 'site', cost_micros: 9_000_000 }),
      row({ state: 'collecting', cost_micros: 0 }),
    ]);
    expect(log.lines).toHaveLength(4);
    expect(log.record).toEqual({
      published: 2,
      inTime: 1,
      typical: '7m 42s',
      longest: '10m 40s',
      again: 1,
      cost: '$1.73',
      gap: '14% over plan',
      close: true,
    });
    expect(auditLog([row({ state: 'failed' })]).record).toBeNull();
  });

  it('is read through the founders’ function, and says so when it cannot be', async () => {
    const db = fakeDb();
    db.onRpc('admin_audits', { data: [row()], error: null });
    expect((await fetchAuditLog(db.client)).lines).toHaveLength(1);
    db.onRpc('admin_audits', { data: null, error: { code: '42501', message: 'no' } });
    await expect(fetchAuditLog(db.client)).rejects.toThrow('The audits could not be read (42501)');
  });
});
