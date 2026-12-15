import { describe, expect, it } from 'vitest';
import type { PromptRow } from '../../lib/supabase/database';
import { fetchClientAliases, promptHistories } from '../../lib/workspaces/projects';
import { fakeDb, filterValue } from './fake-db';

function prompt(id: string, version: number, supersedes: string | null, superseded: boolean): PromptRow {
  return {
    id,
    workspace_id: 'w',
    project_id: 'p',
    text: `${id} text`,
    intent: 'discovery',
    language: 'en',
    country: 'IN',
    schedule: 'weekly',
    priority_rank: null,
    status: 'active',
    is_branded: false,
    version,
    supersedes_id: supersedes,
    superseded_at: superseded ? '2026-12-10T00:00:00Z' : null,
    created_at: `2026-12-0${version}T00:00:00Z`,
  };
}

describe('promptHistories (F2-20)', () => {
  it('groups versions under the current one, newest first', () => {
    const rows = [
      prompt('a1', 1, null, true),
      prompt('b1', 1, null, false),
      prompt('a2', 2, 'a1', true),
      prompt('a3', 3, 'a2', false),
    ];
    const histories = promptHistories(rows);
    expect(histories[0]?.versions.map((version) => version.id)).toEqual(['a3', 'a2', 'a1']);
    expect(histories[1]?.versions.map((version) => version.id)).toEqual(['b1']);
  });

  it('keeps an edited prompt in its place, under the id of its first version', () => {
    // Rows come oldest first: prompt a was made before b, then edited twice after b was made.
    const rows = [
      prompt('a1', 1, null, true),
      prompt('b1', 1, null, false),
      prompt('a2', 2, 'a1', true),
      prompt('a3', 3, 'a2', false),
    ];
    const histories = promptHistories(rows);
    expect(histories.map((history) => history.current.id)).toEqual(['a3', 'b1']);
    expect(histories.map((history) => history.id)).toEqual(['a1', 'b1']);
  });

  it('stops on a broken chain rather than loop', () => {
    const rows = [prompt('x', 2, 'y', false), prompt('y', 1, 'x', true)];
    const [history] = promptHistories(rows);
    expect(history?.versions.length).toBeLessThanOrEqual(rows.length + 1);
  });
});

describe('fetchClientAliases (F2-03)', () => {
  it("returns the client brand's name and its aliases with their case rules", async () => {
    const db = fakeDb();
    db.on('brands', 'select', { data: [{ id: 'b1', name: 'Corvana' }], error: null });
    db.on('brand_aliases', 'select', {
      data: [
        { alias: 'Corvana CRM', match_case: false },
        { alias: 'CVN', match_case: true },
      ],
      error: null,
    });
    expect(await fetchClientAliases(db.client, 'p1')).toEqual([
      { alias: 'Corvana' },
      { alias: 'Corvana CRM', matchCase: false },
      { alias: 'CVN', matchCase: true },
    ]);
    const [brands] = db.queriesOn('brands');
    expect(filterValue(brands!, 'eq', 'role')).toBe('client');
    expect(filterValue(db.queriesOn('brand_aliases')[0]!, 'in', 'brand_id')).toEqual(['b1']);
  });

  it('asks for no aliases when the project has no client brand yet', async () => {
    const db = fakeDb();
    db.on('brands', 'select', { data: [], error: null });
    expect(await fetchClientAliases(db.client, 'p1')).toEqual([]);
    expect(db.queriesOn('brand_aliases')).toEqual([]);
  });
});
