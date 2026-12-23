import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addFix,
  askForBrief,
  editFix,
  pageAddress,
  putOffSuggestion,
  setFixOwner,
  setFixStatus,
  type FixForm,
} from '../../lib/sources/fix-flows';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { table } from '../tracking/table';
import { fakeDb, type FakeDb } from '../workspaces/fake-db';
import { NOW, P, W, fix, fixId, promptId, targetsOfFix } from './rows';

/*
 * What a person does on the fix list, as requests to the database (step 12; F5-09 to F5-11). The
 * functions' own rules are tested against the real database in packages/db.
 */

const PRIYA = 'aaaaaaaa-0000-4000-8000-000000000001';
const ALL = ['chatgpt', 'gemini', 'ai_overview', 'ai_mode'];

let db: FakeDb;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  db = fakeDb();
  db.onRpc('create_fix', { data: fixId(1), error: null });
  db.onRpc('workspace_people', { data: [{ user_id: PRIYA, name: 'Priya Shah' }], error: null });
  db.on('fixes', 'update', { data: [{ id: fixId(1) }], error: null });
});

const form = (extra: Partial<FixForm> = {}): FixForm => ({
  title: ' Get listed on  “Best CRM for startups” ',
  page: 'saashub.example/best-crm',
  dueOn: '2026-12-19',
  notes: ' Ask for Meera. ',
  ownerRole: 'Agency content lead',
  ownerId: PRIYA,
  promptIds: [promptId(1), promptId(2)],
  engines: ALL,
  ...extra,
});
const refusal = (hint: string) => ({ data: null, error: { hint, message: 'refused' } });

describe('“Add a fix” (F5-09, F5-10)', () => {
  const add = (extra: Partial<FixForm> = {}, type: unknown = 'get_listed') =>
    addFix(db.client, { ...form(extra), projectId: P, type });

  it('sends what the dialog holds, tidied; every engine is “all of them”', async () => {
    expect(await add()).toEqual({ ok: true, id: fixId(1) });
    expect(db.rpcCalls).toEqual([
      {
        name: 'create_fix',
        args: {
          p_project_id: P,
          p_type: 'get_listed',
          p_title: 'Get listed on “Best CRM for startups”',
          p_targets: [
            { prompt_id: promptId(1), engines: null },
            { prompt_id: promptId(2), engines: null },
          ],
          p_page_url: 'https://saashub.example/best-crm',
          p_owner_role: 'Agency content lead',
          p_owner_id: PRIYA,
          p_due_on: '2026-12-19',
          p_notes: 'Ask for Meera.',
        },
      },
    ]);
  });

  it('takes a fix with a title and nothing else, or for one engine only', async () => {
    await add({ page: '', dueOn: '', notes: '', ownerRole: '', ownerId: '', promptIds: [], engines: [] });
    expect(db.rpcCalls[0]!.args).toMatchObject({
      p_targets: [],
      p_page_url: null,
      p_owner_role: null,
      p_owner_id: null,
      p_due_on: null,
      p_notes: '',
    });
    await add({ promptIds: [promptId(1)], engines: ['chatgpt', 'perplexity'] });
    expect(db.rpcCalls[1]!.args.p_targets).toEqual([{ prompt_id: promptId(1), engines: ['chatgpt'] }]);
  });

  it('says what is wrong, and sends nothing', async () => {
    const cases: [Partial<FixForm>, string][] = [
      [{ title: '  ' }, WORKSPACE_MESSAGES.fixTitle],
      [{ title: 'x'.repeat(201) }, WORKSPACE_MESSAGES.fixTitle],
      [{ page: 'not an address' }, WORKSPACE_MESSAGES.fixPage],
      [{ page: 'javascript:alert(1)' }, WORKSPACE_MESSAGES.fixPage],
      [{ dueOn: '2026-02-30' }, WORKSPACE_MESSAGES.fixDue],
      [{ dueOn: 'soon' }, WORKSPACE_MESSAGES.fixDue],
      [{ ownerRole: 'x'.repeat(61) }, WORKSPACE_MESSAGES.fixOwner],
      [{ ownerId: 'priya' }, WORKSPACE_MESSAGES.fixOwner],
      [{ promptIds: ['p1'] }, WORKSPACE_MESSAGES.fixTargets],
      [{ engines: [] }, WORKSPACE_MESSAGES.fixEngines],
      [{ notes: 'x'.repeat(4001) }, WORKSPACE_MESSAGES.fixNotes],
    ];
    for (const [extra, error] of cases) expect(await add(extra), error).toEqual({ ok: false, error });
    expect(await add({}, 'write_article')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixType });
    expect(await addFix(db.client, { ...form(), projectId: 'p1', type: 'get_listed' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    expect(db.rpcCalls).toEqual([]);
  });

  it('reads an address as somebody types it', () => {
    expect(pageAddress(' corvana.com/pricing ')).toBe('https://corvana.com/pricing');
    expect(pageAddress('http://corvana.com')).toBe('http://corvana.com/');
    expect(pageAddress('')).toBeNull();
    for (const typed of [
      'localhost',
      'ftp://corvana.com/x',
      'pricing page',
      `corvana.com/${'x'.repeat(2000)}`,
    ])
      expect(pageAddress(typed), typed).toBeUndefined();
  });

  it('passes on what the database refuses, in words', async () => {
    db.onRpc('create_fix', refusal('source_rate'));
    expect(await add()).toEqual({ ok: false, error: WORKSPACE_MESSAGES.sourceRate });
  });
});

describe('“Edit fix” (F5-09, F5-12)', () => {
  const edit = (extra: Partial<Parameters<typeof editFix>[2]> = {}) =>
    editFix(db.client, W, {
      ...form(),
      fixId: fixId(1),
      ownerBefore: { role: 'Agency content lead', id: PRIYA },
      targetsChanged: false,
      ...extra,
    });

  it('leaves the questions and the owner alone unless this form changed them', async () => {
    expect(await edit()).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      {
        name: 'update_fix',
        args: {
          p_fix_id: fixId(1),
          p_title: 'Get listed on “Best CRM for startups”',
          p_page_url: 'https://saashub.example/best-crm',
          p_due_on: '2026-12-19',
          p_notes: 'Ask for Meera.',
          p_targets: null,
        },
      },
    ]);
    expect(db.queriesOn('fixes', 'update')).toEqual([]);
  });

  it('sends the questions and the owner somebody changed', async () => {
    expect(await edit({ targetsChanged: true, engines: ['gemini'], ownerRole: '', ownerId: PRIYA })).toEqual({
      ok: true,
    });
    expect(db.rpcCalls[0]!.args.p_targets).toEqual([
      { prompt_id: promptId(1), engines: ['gemini'] },
      { prompt_id: promptId(2), engines: ['gemini'] },
    ]);
    const [given] = db.queriesOn('fixes', 'update');
    expect(given!.payload).toEqual({ owner_role: null, owner_id: PRIYA });
    expect(given!.filters).toEqual([
      ['eq', 'workspace_id', W],
      ['eq', 'id', fixId(1)],
    ]);
  });

  it('is refused once the fix is done and its questions are settled', async () => {
    db.onRpc('update_fix', refusal('fix_targets_settled'));
    expect(await edit({ targetsChanged: true })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.fixTargetsSettled,
    });
    expect(await edit({ fixId: 'f1' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixGone });
  });
});

describe('the owner menu (F5-09)', () => {
  const give = (owner: unknown) => setFixOwner(db.client, W, { fixId: fixId(1), owner });

  it('sets a role, a person or nobody, and says who it is now', async () => {
    expect(await give('role:Client marketing')).toEqual({ ok: true, notice: 'Owner set: Client marketing.' });
    expect(await give(`person:${PRIYA}`)).toEqual({ ok: true, notice: 'Owner set: Priya Shah.' });
    expect(await give('')).toEqual({ ok: true, notice: 'Owner removed.' });
    expect(db.queriesOn('fixes', 'update').map((query) => query.payload)).toEqual([
      { owner_role: 'Client marketing', owner_id: null },
      { owner_role: null, owner_id: PRIYA },
      { owner_role: null, owner_id: null },
    ]);
  });

  it('refuses somebody who has left, a fix that is gone, and anything the menu does not offer', async () => {
    db.on('fixes', 'update', { data: null, error: { code: '23503', message: 'no such member' } });
    expect(await give(`person:${PRIYA}`)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixOwner });
    db.on('fixes', 'update', { data: [], error: null });
    expect(await give('role:Client')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixGone });
    expect(await give('now')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixOwner });
  });
});

describe('where a fix stands (F5-11)', () => {
  const move = (status: unknown, note: unknown = null) =>
    setFixStatus(db.client, { fixId: fixId(1), status, note }, NOW);

  it('says until when a done fix is watched, or that there is nothing to watch', async () => {
    db.on('fixes', 'select', table([fix(1, { status: 'done', done_at: '2026-12-05T10:00:00Z' })]));
    db.on('fix_targets', 'select', table(targetsOfFix(1, 3)));
    expect(await move('done')).toEqual({
      ok: true,
      notice: 'Marked done. Measuring its target questions until 10 Jan 2027.',
    });
    db.on('fix_targets', 'select', table([]));
    expect(await move('done')).toEqual({
      ok: true,
      notice: 'Marked done. It has no target questions, so nothing is measured.',
    });
    expect(db.rpcCalls[0]).toEqual({
      name: 'set_fix_status',
      args: { p_fix_id: fixId(1), p_status: 'done', p_note: null },
    });
  });

  it('confirms “Won” with the evidence, or takes it with a note', async () => {
    expect(await move('won')).toEqual({
      ok: true,
      notice: 'Confirmed as Won. It will show in the next report’s before and after.',
    });
    expect(await move('won', ' The listing went live. ')).toEqual({
      ok: true,
      notice: 'Marked as Won with your note.',
    });
    expect(db.rpcCalls[1]!.args.p_note).toBe('The listing went live.');
    db.onRpc('set_fix_status', refusal('note_needed'));
    expect(await move('won')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixNoteNeeded });
  });

  it('names the other statuses, and refuses what is none', async () => {
    expect(await move('in_progress')).toEqual({ ok: true, notice: 'Status: In progress.' });
    expect(await move('todo')).toEqual({ ok: true, notice: 'Status: To do.' });
    expect(await move('lost')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixStatus });
  });
});

describe('“Not yet” and “Regenerate brief” (F5-10, F5-11)', () => {
  it('file the person’s request, and say when it cannot be', async () => {
    expect(await putOffSuggestion(db.client, fixId(1))).toEqual({ ok: true });
    expect(await askForBrief(db.client, fixId(1))).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'dismiss_fix_suggestion', args: { p_fix_id: fixId(1) } },
      { name: 'request_fix_brief', args: { p_fix_id: fixId(1) } },
    ]);
    db.onRpc('request_fix_brief', refusal('source_rate'));
    expect(await askForBrief(db.client, fixId(1))).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.sourceRate,
    });
    expect(await askForBrief(db.client, 'f1')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixGone });
    expect(await putOffSuggestion(db.client, null)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.fixGone });
  });
});
