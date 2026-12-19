import { MemoryRawStore, auditPdfObjectKey } from '@cq/adapters/storage';
import { describe, expect, it, vi } from 'vitest';
import { fetchAudit, fetchAudits, hasAudits, runsAudits } from '../../lib/audits/audits';
import {
  createAudit,
  deleteAudit,
  extendLink,
  printAgain,
  readAuditDraft,
  readAuditQuestions,
  runAudit,
  trackAudit,
  type AuditDraftInput,
} from '../../lib/audits/flows';
import { auditDate, auditStatus, auditsToTrack, byPeriod, linkState } from '../../lib/audits/list';
import { memberPdfResponse } from '../../lib/audits/pdf';
import { progressResponse, progressView } from '../../lib/audits/progress';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { toPlanUsage } from '../../lib/workspaces/plans';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { NO_PLAN, usageRow } from '../workspaces/plan-rows';
import {
  AUDIT,
  AUDIT_PROJECT,
  ME,
  QUESTIONS,
  TOKEN,
  WORKSPACE,
  auditRow,
  listItem,
  progressRow,
} from './rows';

/*
 * What the audit screens read and do (step 10), apart from Next.js and React. Who may, what the plan
 * allows and the 24-hour reuse are the database's, tested in packages/db.
 */

const NOW = new Date('2026-12-18T12:00:00Z');
const CHECK = '8b3c4d5e-0000-4000-8000-000000000005';
const draft: AuditDraftInput = {
  domains: [CHECK],
  brandName: ' Lakeview  Yoga ',
  category: 'Yoga studio',
  market: 'IN',
  language: 'en',
  rivals: ['Sunrise Flow Studio', '', ' Prana  House '],
  atOnce: true,
};

describe('the audits list', () => {
  it('says where each audit stands', () => {
    const at = (overrides: Parameters<typeof listItem>[0]) => auditStatus(listItem(overrides), NOW);
    expect(at({})).toBe('new');
    expect(at({ published_at: '2026-12-17T11:59:00Z' })).toBe('ready');
    expect(at({ tracked_project_id: AUDIT_PROJECT })).toBe('client');
    expect(at({ state: 'failed', published_at: null })).toBe('failed');
    for (const state of ['drafting', 'collecting', 'scoring'] as const)
      expect(at({ state, published_at: null })).toBe('running');
    // Not run yet: its questions are drafted for a person to edit.
    expect(at({ state: 'drafting', started_at: null, published_at: null })).toBe('questions');
    expect(at({ state: 'review', started_at: null, published_at: null })).toBe('questions');
  });

  it('says when a link runs out, has run out, or was given longer', () => {
    expect(linkState(listItem(), NOW)).toEqual({
      until: '2027-03-18T10:07:42Z',
      expired: false,
      extended: false,
    });
    expect(linkState(listItem({ link_expires_at: '2027-06-16T10:07:42Z' }), NOW)?.extended).toBe(true);
    expect(linkState(listItem(), new Date('2027-03-18T10:07:42Z'))?.expired).toBe(true);
    expect(linkState(listItem({ published_at: null, link_expires_at: null }), NOW)).toBeNull();
  });

  it('puts an audit in the period it was run in, newest first', () => {
    const audits = [
      listItem({ id: 'a', created_at: '2026-11-20T08:00:00Z', started_at: '2026-11-20T08:00:00Z' }),
      // Drafted before the period began and run in it.
      listItem({ id: 'b', created_at: '2026-11-30T23:50:00Z', started_at: '2026-12-01T00:10:00Z' }),
      listItem({ id: 'c', created_at: '2026-12-05T08:00:00Z', started_at: null }),
    ];
    const ids = (list: readonly { id: string }[]) => list.map((audit) => audit.id);
    const split = byPeriod(audits, '2026-12-01T00:00:00Z');
    expect(ids(split.current)).toEqual(['c', 'b']);
    expect(ids(split.earlier)).toEqual(['a']);
    expect(ids(byPeriod(audits, null).earlier)).toEqual(['c', 'b', 'a']);
    expect(auditDate(audits[2]!)).toBe('2026-12-05T08:00:00Z');
  });

  it('is read newest first, for one workspace, without the reports', async () => {
    const db = fakeDb();
    db.on('audits', 'select', { data: [listItem()], error: null });
    expect(await fetchAudits(db.client, WORKSPACE)).toHaveLength(1);
    const [query] = db.queriesOn('audits');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(WORKSPACE);
    expect(query!.columns).not.toMatch(/\breport\b|branding|cost|link_token/);
  });

  it('opens one audit of this workspace only, and asks nothing for an id that is not one', async () => {
    const db = fakeDb();
    db.on('audits', 'select', { data: [auditRow()], error: null });
    expect((await fetchAudit(db.client, WORKSPACE, AUDIT.toUpperCase()))?.id).toBe(AUDIT);
    const [query] = db.queriesOn('audits');
    expect(filterValue(query!, 'eq', 'workspace_id')).toBe(WORKSPACE);
    expect(filterValue(query!, 'eq', 'id')).toBe(AUDIT);
    expect(query!.columns).not.toMatch(/cost|pdf_key|link_hash/);
    expect(await fetchAudit(db.client, WORKSPACE, 'new')).toBeNull();
    expect(db.queriesOn('audits')).toHaveLength(1);
  });

  it('is for agencies, and for a brand whose plan has audits', async () => {
    const on = (plan: string) => toPlanUsage(usageRow(plan, '2026-12-01T00:00:00Z'));
    const brand = { type: 'brand' } as const;
    expect(runsAudits({ type: 'agency' }, toPlanUsage(NO_PLAN))).toBe(true);
    expect(runsAudits(brand, on('trial'))).toBe(true);
    expect(runsAudits(brand, on('free'))).toBe(true);
    expect(runsAudits(brand, on('brand'))).toBe(false);
    expect(runsAudits(brand, toPlanUsage(NO_PLAN))).toBe(false);
    const db = fakeDb();
    expect(await hasAudits(db.client, WORKSPACE)).toBe(false);
    db.on('audits', 'select', { data: [{ id: AUDIT }], error: null });
    expect(await hasAudits(db.client, WORKSPACE)).toBe(true);
  });
});

describe('the audits project setup offers to start from (F8-06)', () => {
  const ids = (audits: Parameters<typeof auditsToTrack>[0]) =>
    auditsToTrack(audits.map((audit, index) => ({ ...audit, id: index }))).map((audit) => audit.id);
  const of = (domain: string, more: object = {}) => ({ ...listItem({ domain, ...more }) });

  it('are the published ones, the newest of each domain, three at most', () => {
    expect(
      ids([
        of('a.test', { state: 'collecting', published_at: null }),
        of('a.test'),
        of('b.test', { state: 'failed', published_at: null }),
        of('a.test'),
        of('b.test'),
        of('c.test'),
        of('d.test'),
      ]),
    ).toEqual([1, 4, 5]);
    expect(ids([])).toEqual([]);
  });

  it('leaves out a domain that is tracked already, whichever of its audits led there', () => {
    expect(ids([of('a.test'), of('b.test'), of('a.test', { tracked_project_id: AUDIT_PROJECT })])).toEqual([
      1,
    ]);
  });
});

describe('starting an audit (F1-01, F1-02)', () => {
  it('sends the checked domains and the tidied names, with empty rivals left out', () => {
    expect(readAuditDraft(draft)).toEqual({
      domains: [{ request_id: CHECK }],
      brand_name: 'Lakeview Yoga',
      category: 'Yoga studio',
      market: 'IN',
      language: 'en',
      rivals: ['Sunrise Flow Studio', 'Prana House'],
      run_at_once: true,
    });
    expect(readAuditDraft({ ...draft, rivals: [] })?.rivals).toEqual([]);
    expect(readAuditDraft({ ...draft, domains: [CHECK, CHECK.toUpperCase()] })?.domains).toHaveLength(1);
  });

  it.each([
    ['no domain', { domains: [] }],
    ['a domain that was never checked', { domains: ['lakeviewyoga.in'] }],
    ['no brand', { brandName: '  ' }],
    ['no category', { category: '' }],
    ['a market we do not measure', { market: 'DE' }],
    ['a language we do not measure', { language: 'ta' }],
    ['six rivals', { rivals: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    ['a rival’s name that is too long', { rivals: ['x'.repeat(121)] }],
    ['no word on when to run', { atOnce: undefined }],
  ])('refuses %s before asking the database', async (_what, change) => {
    const db = fakeDb();
    expect(await createAudit(db.client, WORKSPACE, { ...draft, ...change })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.auditInvalid,
    });
    expect(db.rpcCalls).toEqual([]);
  });

  it('opens the audit it started, or today’s earlier one', async () => {
    const db = fakeDb();
    db.onRpc('create_audit', { data: { audit_id: AUDIT, reused: true }, error: null });
    expect(await createAudit(db.client, WORKSPACE, draft)).toEqual({
      ok: true,
      auditId: AUDIT,
      reused: true,
    });
    expect(db.rpcCalls[0]).toMatchObject({
      name: 'create_audit',
      args: { p_workspace_id: WORKSPACE, p_intake: { run_at_once: true } },
    });
  });

  it('puts the database’s refusals into words, and names the limit for the upgrade prompt', async () => {
    const db = fakeDb();
    const refusedWith = async (hint: string) => {
      db.onRpc('create_audit', { data: null, error: { hint, message: 'refused' } });
      return createAudit(db.client, WORKSPACE, draft);
    };
    expect(await refusedWith('limit_audits')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.limitAudits,
      limit: 'audits',
    });
    expect(await refusedWith('audits_paused')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.auditsPaused });
    expect(await refusedWith('setup_unchecked')).toMatchObject({ ok: false });
  });
});

describe('running the edited questions (F1-02, F1-12)', () => {
  const NAMES = [{ alias: 'Lakeview' }];

  it('marks a question that names the prospect itself, whatever the browser says', () => {
    const edited = readAuditQuestions(
      [
        { text: ' Is   lakeview any good ', intent: 'discovery', branded: false },
        { text: 'best yoga studio', intent: 'discovery', branded: true },
      ],
      'Lakeview Yoga',
      NAMES,
    );
    expect(edited).toEqual([
      { text: 'Is lakeview any good', intent: 'discovery', branded: true },
      { text: 'best yoga studio', intent: 'discovery', branded: false },
    ]);
    expect(readAuditQuestions([{ text: 'x', intent: 'gossip' }], 'Lakeview Yoga', NAMES)).toBeNull();
    expect(readAuditQuestions('all of them', 'Lakeview Yoga', NAMES)).toBeNull();
  });

  function withAudit(): FakeDb {
    const db = fakeDb();
    db.on('audits', 'select', { data: [auditRow({ state: 'review' })], error: null });
    db.on('brands', 'select', { data: [{ id: 'b1', name: 'Lakeview Yoga' }], error: null });
    db.on('brand_aliases', 'select', { data: [{ alias: 'Lakeview', match_case: false }], error: null });
    return db;
  }

  it('runs them, judged with the names the audit found for the prospect', async () => {
    const db = withAudit();
    db.onRpc('run_audit', { data: { audit_id: AUDIT, reused: false }, error: null });
    const questions = [...QUESTIONS, { text: 'lakeview class timings', intent: 'brand' as const }];
    expect(await runAudit(db.client, WORKSPACE, AUDIT, questions)).toEqual({
      ok: true,
      auditId: AUDIT,
      reused: false,
    });
    const { args } = db.rpcCalls[0]!;
    expect(args.p_audit_id).toBe(AUDIT);
    const sent = args.p_questions as { text: string; branded: boolean }[];
    expect(sent).toHaveLength(16);
    expect(sent.filter((question) => question.branded).map((question) => question.text)).toEqual([
      'is lakeview yoga good',
      'lakeview class timings',
    ]);
  });

  it('says what is wrong with a list that cannot run, without asking the database', async () => {
    const db = withAudit();
    const tooFew = await runAudit(db.client, WORKSPACE, AUDIT, QUESTIONS.slice(0, 14));
    expect(tooFew).toEqual({ ok: false, error: 'An audit asks at least 15 questions; this one has 14.' });
    const twice = await runAudit(db.client, WORKSPACE, AUDIT, [...QUESTIONS, QUESTIONS[0]]);
    expect(twice).toEqual({ ok: false, error: 'Question 16 repeats an earlier one.' });
    expect(db.rpcCalls).toEqual([]);
  });

  it('does not find an audit of another workspace', async () => {
    const db = fakeDb();
    expect(await runAudit(db.client, WORKSPACE, AUDIT, QUESTIONS)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.auditNotFound,
    });
    expect(db.rpcCalls).toEqual([]);
  });
});

describe('a published audit’s buttons (F1-13, section 4.6)', () => {
  it('extends the link, prints the PDF again, ties the client to it and deletes it', async () => {
    const db = fakeDb();
    db.onRpc('extend_audit_link', { data: '2027-06-16T10:07:42Z', error: null });
    expect(await extendLink(db.client, AUDIT)).toEqual({ ok: true, until: '2027-06-16T10:07:42Z' });
    expect(await printAgain(db.client, AUDIT)).toEqual({ ok: true });
    expect(await trackAudit(db.client, AUDIT, AUDIT_PROJECT)).toEqual({ ok: true });
    expect(await deleteAudit(db.client, AUDIT)).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'extend_audit_link', args: { p_audit_id: AUDIT } },
      { name: 'request_audit_pdf', args: { p_audit_id: AUDIT } },
      { name: 'track_audit', args: { p_audit_id: AUDIT, p_project_id: AUDIT_PROJECT } },
      { name: 'delete_audit', args: { p_audit_id: AUDIT } },
    ]);
  });

  it('passes on who may not, in words', async () => {
    const db = fakeDb();
    db.onRpc('delete_audit', { data: null, error: { hint: 'audit_not_yours', message: 'no' } });
    expect(await deleteAudit(db.client, AUDIT)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.auditNotYours,
    });
    db.onRpc('delete_audit', { data: null, error: { hint: 'audit_running', message: 'no' } });
    expect(await deleteAudit(db.client, AUDIT)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.auditRunning,
    });
    expect(await deleteAudit(db.client, 'everything')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.auditNotFound,
    });
  });
});

describe('an audit while it runs (F1-08, F1-19)', () => {
  it('counts the answers per engine, in our order, and the time since it was run', () => {
    const view = progressView(progressRow(), { whiteLabel: true });
    expect(view).toMatchObject({ seconds: 240, answered: 208, requested: 240, took: null, failure: null });
    expect(view.engines.map((engine) => [engine.label, engine.answered, engine.requested])).toEqual([
      ['ChatGPT', 50, 60],
      ['Gemini', 58, 60],
      ['AI Overviews', 60, 60],
      ['AI Mode', 40, 60],
    ]);
    // "No AI Overview" is an answer, not a gap (SP-35), and nothing is missing while it still runs.
    expect(view.engines[2]).toMatchObject({ noOverview: 7, missing: 0 });
    expect(view.engines[3]!.missing).toBe(0);
    expect(view.stages.find((stage) => stage.key === 'collect')).toMatchObject({
      state: 'running',
      detail: '208 of 240 answers in',
    });
  });

  it('says what is missing once it has closed, and how long it took', () => {
    const published = progressRow({
      state: 'published',
      published_at: '2026-12-18T10:07:42Z',
      now: '2026-12-18T15:00:00Z',
      timing: {
        drafted: 24,
        site: 31,
        submitted: 33,
        live: 360,
        live_done: 420,
        closed: 430,
        published: 462,
      },
    });
    const view = progressView(published, { whiteLabel: false, token: TOKEN });
    expect(view.took).toBe('7m 42s');
    expect(view.engines.map((engine) => engine.missing)).toEqual([10, 2, 0, 20]);
    expect(view.link).toBe(`/a/${TOKEN}`);
    expect(view.stages.at(-1)!.detail).toContain('in our branding');
  });

  it('has no clock before the questions are run, and says why an audit stopped', () => {
    const waiting = progressView(progressRow({ state: 'review', started_at: null, engines: [] }), {
      whiteLabel: true,
    });
    expect(waiting).toMatchObject({ seconds: null, answered: 0, requested: 0 });
    const failed = progressView(progressRow({ state: 'failed', failure: 'answers' }), { whiteLabel: true });
    expect(failed.failure).toContain('Too few answers came back');
    expect(failed.failure).toContain('does not count against your plan');
  });

  function member(): FakeDb {
    const db = fakeDb();
    db.on('members', 'select', {
      data: [{ workspace_id: WORKSPACE, role: 'member', status: 'active' }],
      error: null,
    });
    db.on('workspaces', 'select', {
      data: [{ id: WORKSPACE, type: 'agency', name: 'Northlight', status: 'active', plan_id: 'starter' }],
      error: null,
    });
    db.on('audits', 'select', { data: [{ id: AUDIT, link_token: null }], error: null });
    db.onRpc('audit_progress', { data: progressRow(), error: null });
    db.onRpc('plan_usage', { data: [usageRow('starter', '2026-12-01T00:00:00Z')], error: null });
    return db;
  }

  it('answers the workspace’s own people, uncached', async () => {
    const response = await progressResponse({ supabase: member().client, userId: ME }, WORKSPACE, AUDIT);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ state: 'collecting', answered: 208, link: null });
  });

  it('is 401 signed out, and 404 for another workspace, another audit or an id that is not one', async () => {
    const db = member();
    expect((await progressResponse({ supabase: db.client, userId: null }, WORKSPACE, AUDIT)).status).toBe(
      401,
    );
    const caller = { supabase: db.client, userId: ME };
    expect((await progressResponse(caller, '6f1c2a3b-0000-4000-8000-000000000009', AUDIT)).status).toBe(404);
    expect((await progressResponse(caller, WORKSPACE, 'all')).status).toBe(404);
    db.on('audits', 'select', { data: [], error: null });
    expect((await progressResponse(caller, WORKSPACE, AUDIT)).status).toBe(404);
  });

  it('is a plain 500 when the database does not answer, with the reason in our log only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = member();
    db.onRpc('audit_progress', { data: null, error: { message: 'connection lost' } });
    const response = await progressResponse({ supabase: db.client, userId: ME }, WORKSPACE, AUDIT);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'unavailable' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
    log.mockRestore();
  });
});

describe('the PDF for the workspace’s own people (F1-13)', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4');

  async function ask(audit: object | null, who: { userId?: string | null; id?: string } = {}) {
    const { userId = ME, id = AUDIT } = who;
    const store = new MemoryRawStore();
    await store.putFile(auditPdfObjectKey(TOKEN), pdf, 'application/pdf');
    const db = fakeDb();
    db.on('members', 'select', {
      data: [{ workspace_id: WORKSPACE, role: 'member', status: 'active' }],
      error: null,
    });
    db.on('workspaces', 'select', {
      data: [{ id: WORKSPACE, type: 'agency', name: 'Northlight', status: 'active', plan_id: 'starter' }],
      error: null,
    });
    db.on('audits', 'select', { data: audit ? [audit] : [], error: null });
    return memberPdfResponse({ supabase: db.client, userId }, WORKSPACE, id, store);
  }
  const printed = { id: AUDIT, brand_name: 'Lakeview Yoga', link_token: TOKEN, pdf_state: 'ready' };

  it('is theirs whether or not the public link still works', async () => {
    const response = await ask(printed);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('Lakeview%20Yoga.pdf');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf);
  });

  it('is nobody else’s, and not there before it is printed', async () => {
    expect((await ask(printed, { userId: null })).status).toBe(401);
    expect((await ask(null)).status).toBe(404);
    expect((await ask(printed, { id: 'latest' })).status).toBe(404);
    expect((await ask({ ...printed, pdf_state: 'pending' })).status).toBe(404);
    expect((await ask({ ...printed, link_token: null })).status).toBe(404);
  });
});
