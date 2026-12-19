import { corvanaReport } from '@cq/audit/sample';
import { pageCheck, parseSiteInput } from '@cq/onboarding';
import { SITE_FIXTURES, type SiteFixtureHost } from '@cq/onboarding/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAuditStart, startTracking } from '../../lib/audits/start';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { AUDIT, AUDIT_PROJECT, QUESTIONS, WORKSPACE, auditRow } from './rows';

/* What project setup takes over from an audit (step 10; F8-04, F8-06), and the tie it leaves. */

const MAIN = '0b9c1d2e-0000-4000-8000-0000000000a1';
const COUNTRY = '0b9c1d2e-0000-4000-8000-0000000000a2';
const OLDER = '0b9c1d2e-0000-4000-8000-0000000000a3';
const PROJECT = '7a2b3c4d-0000-4000-8000-0000000000a4';

/** A domain's check as the worker stored it, from a recorded home page. */
function check(id: string, host: SiteFixtureHost) {
  const input = parseSiteInput(host);
  if (!input.ok) throw new Error(host);
  const now = new Date('2026-12-18T09:58:00Z');
  return {
    id,
    kind: 'domain',
    state: 'done',
    result: pageCheck({ kind: 'domain', input: host, now }, input, host, SITE_FIXTURES[host].read),
  };
}

const named = (name: string, ...aliases: string[]) => ({
  name,
  spans: aliases.map((alias) => ({ alias, start: 0, end: alias.length })),
});

const corvana = auditRow({
  domain: 'corvana.com',
  brand_name: 'Corvana CRM',
  category: 'CRM software',
  rivals: ['PipeLoop', 'Briskly'],
  report: corvanaReport,
});

let db: FakeDb;
beforeEach(() => {
  db = fakeDb();
  db.on('project_domains', 'select', {
    data: [{ domain: 'corvana.com' }, { domain: 'corvana.in' }],
    error: null,
  });
  db.on('setup_requests', 'select', {
    data: [check(COUNTRY, 'corvana.in'), check(MAIN, 'corvana.com'), check(OLDER, 'corvana.com')],
    error: null,
  });
  db.on('extractions', 'select', {
    data: [
      { brands: [named('Corvana CRM', 'Corvana', 'corvana.com'), named('PipeLoop', 'PipeLoop')] },
      { brands: [named('Corvana CRM', 'Corvana'), named('PipeLoop', 'Pipeloop CRM')] },
    ],
    error: null,
  });
});

describe('a project that starts from an audit', () => {
  it('takes its details, its checked domains and its questions', async () => {
    const start = await fetchAuditStart(db.client, corvana);
    expect(start).toMatchObject({
      auditId: AUDIT,
      brandName: 'Corvana CRM',
      category: 'CRM software',
      market: 'IN',
      language: 'en',
      domains: ['corvana.com', 'corvana.in'],
    });
    // The newest check of each domain, in the domains' order.
    expect(start.checks.map((one) => [one.id, one.site.host])).toEqual([
      [MAIN, 'corvana.com'],
      [COUNTRY, 'corvana.in'],
    ]);
    expect(start.questions).toHaveLength(QUESTIONS.length);
    expect(start.questions[0]).toEqual({
      text: 'best yoga studio in india',
      intent: 'discovery',
      language: 'en',
    });
    expect(filterValue(db.queriesOn('extractions')[0]!, 'eq', 'project_id')).toBe(AUDIT_PROJECT);
    expect(filterValue(db.queriesOn('setup_requests')[0]!, 'eq', 'workspace_id')).toBe(WORKSPACE);
  });

  it('takes what the answers call the brand and its rivals, the domains left out (F8-04)', async () => {
    const start = await fetchAuditStart(db.client, corvana);
    expect(start.names).toEqual(['Corvana']);
    expect(start.rivals.map(({ name, names }) => [name, names])).toEqual([
      ['PipeLoop', ['Pipeloop CRM']],
      ['Briskly', []],
    ]);
  });

  it('checks every domain again once one of the checks is gone or no longer good', async () => {
    db.on('setup_requests', 'select', { data: [check(MAIN, 'corvana.com')], error: null });
    const start = await fetchAuditStart(db.client, corvana);
    expect(start.checks).toEqual([]);
    expect(start.domains).toEqual(['corvana.com', 'corvana.in']);

    db.on('project_domains', 'select', { data: [{ domain: 'halvora.com' }], error: null });
    db.on('setup_requests', 'select', { data: [check(MAIN, 'halvora.com')], error: null }); // parked
    const parked = await fetchAuditStart(db.client, auditRow({ domain: 'halvora.com' }));
    expect(parked.checks).toEqual([]);
  });

  it('takes the rivals found in the answers when none were typed, with a site they are cited by', async () => {
    const report = {
      ...corvanaReport,
      shareOfVoice: {
        ...corvanaReport.shareOfVoice,
        rows: corvanaReport.shareOfVoice.rows.map((row) => ({ ...row, found: row.name === 'PipeLoop' })),
      },
      sites: [{ ...corvanaReport.sites[0]!, site: 'pipeloop.com' }],
    };
    const start = await fetchAuditStart(db.client, { ...corvana, rivals: [], report });
    expect(start.rivals).toEqual([{ name: 'PipeLoop', names: ['Pipeloop CRM'], site: 'pipeloop.com' }]);
  });

  it('fails aloud rather than starting from half an audit', async () => {
    db.on('extractions', 'select', { data: null, error: { message: 'timeout' } });
    await expect(fetchAuditStart(db.client, corvana)).rejects.toThrow('timeout');
  });
});

describe('“Start tracking” (F8-01)', () => {
  const draft = {
    brandName: 'Corvana CRM',
    market: 'IN',
    language: 'en',
    domains: [MAIN],
    aliases: [],
    rivals: [],
    facts: [],
    prompts: [{ text: 'best crm for small teams', intent: 'discovery', language: 'en', schedule: 'weekly' }],
  };
  const calls = () => db.rpcCalls.map((call) => call.name);

  it('ties the project to the audit it came from', async () => {
    db.onRpc('create_project_setup', { data: PROJECT, error: null });
    db.onRpc('track_audit', { data: null, error: null });
    expect(await startTracking(db.client, WORKSPACE, draft, AUDIT)).toEqual({ ok: true, projectId: PROJECT });
    expect(db.rpcCalls.at(-1)).toEqual({
      name: 'track_audit',
      args: { p_audit_id: AUDIT, p_project_id: PROJECT },
    });
    // Guided setup without an audit ties nothing.
    await startTracking(db.client, WORKSPACE, draft);
    expect(calls()).toEqual(['create_project_setup', 'track_audit', 'create_project_setup']);
  });

  it('keeps the project when the audit is gone, and ties nothing when it was not saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.onRpc('create_project_setup', { data: PROJECT, error: null });
    db.onRpc('track_audit', { data: null, error: { hint: 'audit_not_found', message: 'gone' } });
    expect(await startTracking(db.client, WORKSPACE, draft, AUDIT)).toEqual({ ok: true, projectId: PROJECT });

    db.onRpc('create_project_setup', { data: null, error: { hint: 'limit_projects', message: 'full' } });
    expect(await startTracking(db.client, WORKSPACE, draft, AUDIT)).toMatchObject({
      ok: false,
      limit: 'projects',
    });
    expect(calls()).toEqual(['create_project_setup', 'track_audit', 'create_project_setup']);
    vi.restoreAllMocks();
  });
});
