import { numberValue, storedMetricValue } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { projectMetricsResponse } from '../../lib/tracking/export';
import { fakeDb, filterValue } from '../workspaces/fake-db';
import { CORVANA, PIPELOOP, WEEK, corvanaTiles, row } from './rows';

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000a1';

function member(project: { id: string; brand_name: string } | null) {
  const db = fakeDb();
  db.on('members', 'select', { data: [{ workspace_id: WS, role: 'member', status: 'active' }], error: null });
  db.on('workspaces', 'select', {
    data: [
      {
        id: WS,
        type: 'agency',
        name: 'Northlight',
        status: 'active',
        billing_country: 'IN',
        plan_id: null,
        deletion_scheduled_for: null,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    error: null,
  });
  db.on('projects', 'select', { data: project ? [project] : [], error: null });
  db.on('brands', 'select', {
    data: [
      { id: CORVANA, name: 'Corvana', role: 'client' },
      { id: PIPELOOP, name: 'PipeLoop', role: 'rival' },
    ],
    error: null,
  });
  const scope = { workspace_id: WS, project_id: PROJECT };
  const stored = [
    ...corvanaTiles().filter((each) => each.week === WEEK),
    row('phrases', numberValue({ value: 1 }), {
      brand_id: PIPELOOP,
      detail: { phrases: [{ text: 'simple pipeline', count: 41 }] },
    }),
  ].map((each, index) => ({
    id: index + 1,
    computed_at: '2026-12-02T00:00:00Z',
    ...storedMetricValue(scope, each),
  }));
  // First the weeks with numbers, then the week's rows.
  db.on('metric_values', 'select', { data: [{ week: WEEK }], error: null }, { data: stored, error: null });
  return { db, caller: { supabase: db.client, userId: 'u1' } };
}

const params = (query = '') => new URLSearchParams(query);

describe('the metrics CSV download (F2-12, SP-33, SP-05)', () => {
  it('answers 401 without a session and 404 for a workspace or project that is not the caller’s', async () => {
    const db = fakeDb();
    expect(
      (await projectMetricsResponse({ supabase: db.client, userId: null }, WS, PROJECT, params())).status,
    ).toBe(401);
    expect(db.queries).toEqual([]);
    const { caller } = member(null);
    expect((await projectMetricsResponse(caller, WS, PROJECT, params())).status).toBe(404);
    expect(
      (await projectMetricsResponse(caller, '6f1c2a3b-0000-4000-8000-000000000009', PROJECT, params()))
        .status,
    ).toBe(404);
    expect((await projectMetricsResponse(caller, WS, 'not-a-uuid', params())).status).toBe(404);
  });

  it('lets any member download the week’s metrics as UTF-8 CSV, never cached', async () => {
    const { caller, db } = member({ id: PROJECT, brand_name: 'Corvana' });
    const response = await projectMetricsResponse(caller, WS, PROJECT, params('week=2026-11-30'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe(
      'attachment; filename="corvana-metrics-2026-11-30.csv"',
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const bytes = new Uint8Array(await response.clone().arrayBuffer());
    // A byte order mark first, so spreadsheets read ₹ and Devanagari as UTF-8.
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await response.text();
    expect(text.startsWith('Week,Prompts,Engine')).toBe(true);
    expect(text).toContain(',Corvana,Mention rate,38.1%,');
    expect(text).not.toContain('simple pipeline');
    // The week's rows are read for this project and week only, with the person's own session.
    const read = db.queriesOn('metric_values').at(-1);
    expect(read && filterValue(read, 'eq', 'project_id')).toBe(PROJECT);
    expect(read && filterValue(read, 'in', 'week')).toEqual([WEEK]);
  });

  it('serves the latest week when the address names none or one without numbers', async () => {
    const { caller } = member({ id: PROJECT, brand_name: 'Corvana' });
    const response = await projectMetricsResponse(caller, WS, PROJECT, params('week=2026-11-23'));
    expect(response.headers.get('content-disposition')).toContain('2026-11-30');
  });
});
