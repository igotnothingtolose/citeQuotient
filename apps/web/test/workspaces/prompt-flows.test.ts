import { describe, expect, it, vi } from 'vitest';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue } from './fake-db';

/*
 * The prompt screen's changes (step 08 section 4.3; F2-02, F2-03, F2-19): what is checked before
 * the database is asked, what is sent, and how its refusals read. The database's own rules (RLS,
 * the plan's limits) are tested in packages/db.
 */

vi.mock('../../lib/email/send', () => ({ sendEmail: vi.fn() }));
const {
  MAX_PROMPTS_AT_ONCE,
  PROMPT_MESSAGES,
  addPrompt,
  parseNewPrompt,
  savePromptSettings,
  setPromptStatus,
} = await import('../../lib/workspaces/prompt-flows');

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000d1';
const PROMPT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const OTHER = '6f1c2a3b-0000-4000-8000-0000000000c2';

const fields = {
  projectId: PROJECT,
  text: '  best CRM   for small business in India ',
  intent: 'discovery',
  language: 'en',
  country: 'IN',
  schedule: 'weekly',
};

function projectDb(current: Array<{ text: string; language: string; country: string }> = []) {
  const db = fakeDb();
  db.on('projects', 'select', { data: [{ id: PROJECT, status: 'active' }], error: null });
  db.on('prompts', 'select', { data: current, error: null });
  db.on('brands', 'select', { data: [{ id: 'b1', name: 'Corvana' }], error: null });
  db.on('brand_aliases', 'select', { data: [{ alias: 'Corvana', match_case: false }], error: null });
  return db;
}

describe('a new prompt’s fields (F2-02)', () => {
  it('tidies the text and checks every field, weekly unless daily is asked for', () => {
    expect(parseNewPrompt({ ...fields, schedule: undefined })).toEqual({
      projectId: PROJECT,
      text: 'best CRM for small business in India',
      intent: 'discovery',
      language: 'en',
      country: 'IN',
      schedule: 'weekly',
    });
    expect(parseNewPrompt({ ...fields, projectId: 'p1' })).toEqual({
      ok: false,
      error: PROMPT_MESSAGES.projectNotFound,
    });
    expect(parseNewPrompt({ ...fields, text: ' ' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.promptText,
    });
    for (const bad of [{ intent: 'shopping' }, { language: 'fr' }, { country: 'DE' }, { schedule: 'hourly' }])
      expect(parseNewPrompt({ ...fields, ...bad })).toEqual({ ok: false, error: PROMPT_MESSAGES.fields });
  });
});

describe('adding a prompt (F2-02, F2-03)', () => {
  it('adds it to the project, branded or not by the client’s names, never by the form', async () => {
    const db = projectDb();
    expect(
      await addPrompt(db.client, WS, { ...fields, text: 'Corvana vs PipeLoop', is_branded: false } as never),
    ).toEqual({ ok: true, branded: true, projectId: PROJECT });
    const [insert] = db.queriesOn('prompts', 'insert');
    expect(insert?.payload).toEqual({
      workspace_id: WS,
      project_id: PROJECT,
      text: 'Corvana vs PipeLoop',
      intent: 'discovery',
      language: 'en',
      country: 'IN',
      schedule: 'weekly',
      status: 'active',
      is_branded: true,
    });
    const [project] = db.queriesOn('projects', 'select');
    expect(project && filterValue(project, 'eq', 'workspace_id')).toBe(WS);
    expect(project && filterValue(project, 'neq', 'status')).toBe('archived');

    const plain = projectDb();
    expect(await addPrompt(plain.client, WS, fields)).toMatchObject({ ok: true, branded: false });
  });

  it('refuses a prompt the project already asks in that language and country', async () => {
    const db = projectDb([{ text: 'Best CRM for small business in india', language: 'en', country: 'IN' }]);
    expect(await addPrompt(db.client, WS, fields)).toEqual({ ok: false, error: PROMPT_MESSAGES.duplicate });
    expect(db.queriesOn('prompts', 'insert')).toHaveLength(0);
    const hindi = projectDb([
      { text: 'Best CRM for small business in india', language: 'hi', country: 'IN' },
    ]);
    expect(await addPrompt(hindi.client, WS, fields)).toMatchObject({ ok: true });
  });

  it('refuses another workspace’s project, and words the plan’s limits as the database states them', async () => {
    const missing = fakeDb();
    missing.on('projects', 'select', { data: [], error: null });
    expect(await addPrompt(missing.client, WS, fields)).toEqual({
      ok: false,
      error: PROMPT_MESSAGES.projectNotFound,
    });

    const full = projectDb();
    full.on('prompts', 'insert', {
      data: null,
      error: { code: 'P0001', hint: 'limit_prompts', message: 'Prompt limit reached on Agency Starter' },
    });
    expect(await addPrompt(full.client, WS, fields)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.limitPrompts,
    });
    const daily = projectDb();
    daily.on('prompts', 'insert', {
      data: null,
      error: { code: 'P0001', hint: 'limit_daily_prompts', message: 'Daily prompt limit reached' },
    });
    expect(await addPrompt(daily.client, WS, { ...fields, schedule: 'daily' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.limitDailyPrompts,
    });
  });
});

describe('pausing and resuming prompts (section 4.3)', () => {
  it('changes the current versions named, in this workspace, and counts what changed', async () => {
    const db = fakeDb();
    db.on('prompts', 'update', { data: [{ id: PROMPT }], error: null });
    expect(
      await setPromptStatus(db.client, WS, {
        promptIds: [PROMPT, PROMPT.toUpperCase(), OTHER, 'not-an-id'],
        status: 'paused',
      }),
    ).toEqual({ ok: true, changed: 1 });
    const [update] = db.queriesOn('prompts', 'update');
    expect(update?.payload).toEqual({ status: 'paused' });
    expect(update && filterValue(update, 'eq', 'workspace_id')).toBe(WS);
    expect(update && filterValue(update, 'in', 'id')).toEqual([PROMPT, OTHER]);
    expect(update && filterValue(update, 'is', 'superseded_at')).toBeNull();
    expect(update && filterValue(update, 'neq', 'status')).toBe('paused');
  });

  it('needs a prompt and a known status, and says when resuming passes the plan', async () => {
    const db = fakeDb();
    for (const input of [
      { promptIds: [], status: 'paused' },
      { promptIds: [PROMPT], status: 'archived' },
      {
        promptIds: Array.from({ length: MAX_PROMPTS_AT_ONCE + 1 }, () => crypto.randomUUID()),
        status: 'paused',
      },
    ])
      expect(await setPromptStatus(db.client, WS, input)).toEqual({
        ok: false,
        error: PROMPT_MESSAGES.noneChosen,
      });
    expect(db.queriesOn('prompts', 'update')).toHaveLength(0);
    db.on('prompts', 'update', {
      data: null,
      error: { code: 'P0001', hint: 'limit_prompts', message: 'Prompt limit reached on Agency Starter' },
    });
    expect(await setPromptStatus(db.client, WS, { promptIds: [PROMPT], status: 'active' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.limitPrompts,
    });
  });
});

describe('a prompt’s intent and schedule (F2-02, F2-19)', () => {
  const current = { id: PROMPT, intent: 'discovery', schedule: 'weekly', superseded_at: null };

  it('changes them in place on the current version, and only when they change', async () => {
    const db = fakeDb();
    db.on('prompts', 'select', { data: [current], error: null });
    expect(
      await savePromptSettings(db.client, WS, { promptId: PROMPT, intent: 'discovery', schedule: 'weekly' }),
    ).toEqual({ ok: true, changed: false });
    expect(db.queriesOn('prompts', 'update')).toHaveLength(0);
    expect(
      await savePromptSettings(db.client, WS, { promptId: PROMPT, intent: 'price', schedule: 'daily' }),
    ).toEqual({ ok: true, changed: true });
    const [update] = db.queriesOn('prompts', 'update');
    expect(update?.payload).toEqual({ intent: 'price', schedule: 'daily' });
    expect(update && filterValue(update, 'eq', 'id')).toBe(PROMPT);
  });

  it('refuses an earlier version, an unknown prompt or value, and words the daily limit', async () => {
    const old = fakeDb();
    old.on('prompts', 'select', {
      data: [{ ...current, superseded_at: '2026-12-01T00:00:00Z' }],
      error: null,
    });
    expect(
      await savePromptSettings(old.client, WS, { promptId: PROMPT, intent: 'price', schedule: 'weekly' }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.promptSuperseded });
    const none = fakeDb();
    none.on('prompts', 'select', { data: [], error: null });
    expect(
      await savePromptSettings(none.client, WS, { promptId: PROMPT, intent: 'price', schedule: 'weekly' }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.promptNotFound });
    expect(
      await savePromptSettings(none.client, WS, { promptId: PROMPT, intent: 'price', schedule: 'hourly' }),
    ).toEqual({ ok: false, error: PROMPT_MESSAGES.fields });
    const daily = fakeDb();
    daily.on('prompts', 'select', { data: [current], error: null });
    daily.on('prompts', 'update', {
      data: null,
      error: {
        code: 'P0001',
        hint: 'limit_daily_prompts',
        message: 'Daily prompt limit reached on Agency Starter',
      },
    });
    expect(
      await savePromptSettings(daily.client, WS, {
        promptId: PROMPT,
        intent: 'discovery',
        schedule: 'daily',
      }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.limitDailyPrompts });
  });
});
