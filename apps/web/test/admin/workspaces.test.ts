import { describe, expect, it } from 'vitest';
import { ADMIN_MESSAGES } from '../../lib/admin/ops';
import {
  WORKSPACE_ADMIN_MESSAGES,
  createPilotWorkspace,
  customLimitsLine,
  extendWorkspacePlan,
  fetchAdminWorkspaces,
  readDays,
  readLimits,
  setWorkspacePlan,
} from '../../lib/admin/workspaces';
import { fakeDb } from '../workspaces/fake-db';
import { usageRow } from '../workspaces/plan-rows';

// The founders' workspace tools on /admin (step 07 section 4.6; G2): what the web app checks before
// it asks the database, the calls it makes, and the refusals in words.

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const refusal = (hint: string, code = '22023') => ({ data: null, error: { code, hint, message: hint } });

describe('every workspace, for the founders', () => {
  it('reads each workspace with its Owner, plan and usage', async () => {
    const db = fakeDb();
    db.onRpc('admin_workspaces', {
      data: [
        {
          ...usageRow('pilot', '2026-12-10T00:00:00.000Z', { projects_used: 2, prompts_used: 40 }),
          id: W,
          name: 'Northlight Digital',
          type: 'agency',
          status: 'active',
          billing_country: 'IN',
          created_at: '2026-12-10T00:00:00.000Z',
          owner_email: 'owner@northlight.example',
          custom_limits: { prompts: 120 },
        },
      ],
      error: null,
    });
    const [workspace] = await fetchAdminWorkspaces(db.client);
    expect(workspace).toMatchObject({
      id: W,
      name: 'Northlight Digital',
      type: 'agency',
      billingCountry: 'IN',
      ownerEmail: 'owner@northlight.example',
      customLimits: { prompts: 120 },
      usage: {
        planId: 'pilot',
        kind: 'pilot',
        whiteLabel: true,
        limits: { projects: 3, prompts: 100 },
        used: { projects: 2, prompts: 40 },
      },
    });
    expect(db.rpcCalls).toEqual([{ name: 'admin_workspaces', args: undefined }]);
  });

  it('fails loudly when the founder check refuses, rather than show no workspaces', async () => {
    const db = fakeDb();
    db.onRpc('admin_workspaces', refusal('not_founder', '42501'));
    await expect(fetchAdminWorkspaces(db.client)).rejects.toThrow('could not be read (42501)');
  });
});

describe('a pilot workspace (Gate 2)', () => {
  it('asks for the Owner’s address, the agency’s name and the billing country', async () => {
    const db = fakeDb();
    db.onRpc('admin_create_pilot_workspace', { data: W, error: null });
    expect(
      await createPilotWorkspace(db.client, {
        email: ' Owner@Northlight.example ',
        name: '  Northlight   Digital ',
        country: 'in',
      }),
    ).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      {
        name: 'admin_create_pilot_workspace',
        args: {
          p_owner_email: 'owner@northlight.example',
          p_name: 'Northlight Digital',
          p_billing_country: 'IN',
        },
      },
    ]);
  });

  it('marks what is missing before asking the database', async () => {
    const db = fakeDb();
    const good = { email: 'owner@northlight.example', name: 'Northlight Digital', country: 'IN' };
    expect(await createPilotWorkspace(db.client, { ...good, email: 'owner' })).toEqual({
      ok: false,
      error: WORKSPACE_ADMIN_MESSAGES.email,
      field: 'email',
    });
    expect(await createPilotWorkspace(db.client, { ...good, name: ' ' })).toMatchObject({ field: 'name' });
    expect(await createPilotWorkspace(db.client, { ...good, country: 'XX' })).toMatchObject({
      field: 'country',
    });
    expect(db.rpcCalls).toEqual([]);
  });

  it('says when no confirmed account uses the address, and refuses anyone but the founders', async () => {
    const good = { email: 'owner@northlight.example', name: 'Northlight Digital', country: 'IN' };
    const answers = [
      [refusal('owner_unknown'), { ok: false, error: WORKSPACE_ADMIN_MESSAGES.ownerUnknown, field: 'email' }],
      [refusal('not_founder', '42501'), { ok: false, error: ADMIN_MESSAGES.notFounder }],
      [refusal('', '42501'), { ok: false, error: ADMIN_MESSAGES.notFounder }],
      [refusal('', 'XX000'), { ok: false, error: ADMIN_MESSAGES.failed }],
    ] as const;
    for (const [answer, words] of answers) {
      const db = fakeDb();
      db.onRpc('admin_create_pilot_workspace', answer);
      expect(await createPilotWorkspace(db.client, good)).toEqual(words);
    }
  });
});

describe('a plan changed by hand', () => {
  it('reads days and the workspace’s own limits as typed', () => {
    expect([readDays(''), readDays(' 30 '), readDays('0'), readDays('366'), readDays('1.5')]).toEqual([
      null,
      30,
      undefined,
      undefined,
      undefined,
    ]);
    const typed = (values: Record<string, string>) => readLimits((name) => values[name]);
    expect(typed({})).toEqual({});
    expect(typed({ limit_prompts: ' 1,000 ', limit_audits: '0', limit_projects: '' })).toEqual({
      prompts: 1000,
      audits: 0,
    });
    for (const bad of ['-1', '1.5', 'ten', '100001']) expect(typed({ limit_daily_prompts: bad })).toBeNull();
  });

  it('sends the plan, the days and the limits; none at all leaves the plan’s own', async () => {
    const db = fakeDb();
    db.onRpc('admin_set_plan', { data: {}, error: null });
    expect(
      await setWorkspacePlan(db.client, {
        workspaceId: W.toUpperCase(),
        planId: 'scale',
        days: '',
        limits: { prompts: 800 },
      }),
    ).toEqual({ ok: true });
    expect(
      await setWorkspacePlan(db.client, { workspaceId: W, planId: 'pilot', days: '45', limits: {} }),
    ).toEqual({
      ok: true,
    });
    expect(db.rpcCalls).toEqual([
      {
        name: 'admin_set_plan',
        args: { p_workspace_id: W, p_plan_id: 'scale', p_days: null, p_limits: { prompts: 800 } },
      },
      { name: 'admin_set_plan', args: { p_workspace_id: W, p_plan_id: 'pilot', p_days: 45, p_limits: null } },
    ]);
  });

  it('refuses what is not a plan, a day count or a limit, and says why the database refused', async () => {
    const db = fakeDb();
    const base = { workspaceId: W, planId: 'starter', days: '', limits: {} };
    expect(await setWorkspacePlan(db.client, { ...base, workspaceId: 'w1' })).toEqual({
      ok: false,
      error: WORKSPACE_ADMIN_MESSAGES.gone,
    });
    expect(await setWorkspacePlan(db.client, { ...base, planId: 'Drop table' })).toMatchObject({
      field: 'plan',
    });
    expect(await setWorkspacePlan(db.client, { ...base, days: '0' })).toMatchObject({ field: 'days' });
    expect(await setWorkspacePlan(db.client, { ...base, limits: null })).toMatchObject({ field: 'limits' });
    expect(db.rpcCalls).toEqual([]);

    const answers = [
      ['plan_unavailable', WORKSPACE_ADMIN_MESSAGES.planUnavailable],
      ['invalid_days', WORKSPACE_ADMIN_MESSAGES.days],
      ['invalid_limits', WORKSPACE_ADMIN_MESSAGES.limits],
      ['workspace_not_found', WORKSPACE_ADMIN_MESSAGES.gone],
    ] as const;
    for (const [hint, words] of answers) {
      const refused = fakeDb();
      refused.onRpc('admin_set_plan', refusal(hint, hint === 'workspace_not_found' ? 'P0002' : '22023'));
      expect(await setWorkspacePlan(refused.client, base)).toMatchObject({ ok: false, error: words });
    }
  });

  it('words the workspace’s own limits for the table', () => {
    expect(customLimitsLine(null)).toBeNull();
    expect(customLimitsLine({})).toBeNull();
    expect(customLimitsLine({ audits: null, prompts: 1200, projects: 40 })).toBe(
      'Own limits: 40 projects, 1,200 prompts, audits not limited',
    );
  });
});

describe('a trial or pilot extended', () => {
  it('sends the days, which it needs', async () => {
    const db = fakeDb();
    db.onRpc('admin_extend_plan', { data: {}, error: null });
    expect(await extendWorkspacePlan(db.client, { workspaceId: W, days: '14' })).toEqual({ ok: true });
    expect(await extendWorkspacePlan(db.client, { workspaceId: W, days: '' })).toMatchObject({
      field: 'days',
    });
    expect(db.rpcCalls).toEqual([{ name: 'admin_extend_plan', args: { p_workspace_id: W, p_days: 14 } }]);

    const refused = fakeDb();
    refused.onRpc('admin_extend_plan', refusal('plan_has_no_end'));
    expect(await extendWorkspacePlan(refused.client, { workspaceId: W, days: '14' })).toEqual({
      ok: false,
      error: WORKSPACE_ADMIN_MESSAGES.noEnd,
    });
    refused.onRpc('admin_extend_plan', refusal('plan_is_paid'));
    expect(await extendWorkspacePlan(refused.client, { workspaceId: W, days: '14' })).toEqual({
      ok: false,
      error: WORKSPACE_ADMIN_MESSAGES.paid,
    });
  });
});
