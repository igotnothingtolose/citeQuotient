import { describe, expect, it } from 'vitest';
import {
  addFact,
  factAddedNotice,
  factItem,
  removeFact,
  saveFact,
  type Fact,
} from '../../lib/workspaces/facts';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue } from './fake-db';

/* The facts sheet after setup (step 14; F7-04): what wrong-fact alerts hold answers against. */

const W = '6f1c2a3b-0000-4000-8000-000000000001';
const P = '7a2b3c4d-0000-4000-8000-000000000002';
const FACT = '8a2b3c4d-0000-4000-8000-000000000003';
const NOW = new Date('2026-12-05T10:00:00Z');

const starter: Fact = {
  id: FACT,
  field: 'plan',
  value: 'Starter plan: ₹799 a month',
  source: 'website',
  source_url: 'https://www.corvana.com/pricing/',
  confirmed_at: '2026-11-18T09:00:00Z',
};

function sheet(...facts: Fact[]) {
  const db = fakeDb();
  db.on('projects', 'select', { data: [{ id: P }], error: null });
  db.on('facts', 'select', { data: facts, error: null });
  return db;
}

describe('a line of the sheet as Project setup shows it', () => {
  it('says where it comes from and when somebody confirmed it', () => {
    expect(factItem(starter, NOW)).toEqual({
      id: FACT,
      label: 'Plan',
      value: 'Starter plan: ₹799 a month',
      source: 'From corvana.com/pricing, confirmed 18 Nov',
      unconfirmed: false,
    });
    expect(factItem({ ...starter, source: 'user', source_url: null }, NOW).source).toBe(
      'Written by your team, confirmed 18 Nov',
    );
    // Typed facts count whether or not a day was kept, as in the demo data.
    expect(factItem({ ...starter, source: 'user', confirmed_at: null }, NOW)).toMatchObject({
      source: 'Written by your team',
      unconfirmed: false,
    });
  });

  it('says that a line nobody has confirmed is not used', () => {
    expect(factItem({ ...starter, confirmed_at: null }, NOW)).toMatchObject({
      source: 'From corvana.com/pricing. Not confirmed, so no answer is held against it yet',
      unconfirmed: true,
    });
    expect(factItem({ ...starter, source_url: null }, NOW).source).toBe('From the website, confirmed 18 Nov');
  });
});

describe('writing a fact', () => {
  it('stores it as the person’s own, confirmed now, its spaces tidied', async () => {
    const db = sheet(starter);
    const result = await addFact(db.client, W, {
      projectId: P,
      field: 'price',
      value: '  Growth plan:   ₹1,499 a month ',
    });
    expect(result).toEqual({ ok: true, field: 'price', value: 'Growth plan: ₹1,499 a month' });
    const [insert] = db.queriesOn('facts', 'insert');
    expect(insert!.payload).toMatchObject({
      workspace_id: W,
      project_id: P,
      field: 'price',
      value: 'Growth plan: ₹1,499 a month',
      source: 'user',
    });
    expect((insert!.payload as { confirmed_at: string }).confirmed_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(factAddedNotice({ field: 'price' })).toBe('Price added. Answers are held against it from now on.');
  });

  it('refuses what is no fact, one that is there already, and more than 50', async () => {
    const db = sheet(starter);
    const add = (over: object) =>
      addFact(db.client, W, { projectId: P, field: 'plan', value: 'Team plan: ₹3,999', ...over });
    expect(await add({ projectId: 'x' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect(await add({ field: 'colour' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.factField });
    expect(await add({ value: '  ' })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.factText });
    expect(await add({ value: 'x'.repeat(501) })).toEqual({ ok: false, error: WORKSPACE_MESSAGES.factText });
    expect(await add({ value: 'starter plan: ₹799 a month' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.factTaken,
    });
    const full = sheet(
      ...Array.from({ length: 50 }, (_, index) => ({ ...starter, id: `f${index}`, value: `Fact ${index}` })),
    );
    expect(await addFact(full.client, W, { projectId: P, field: 'plan', value: 'One more' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.factsFull,
    });
    expect([...db.queriesOn('facts', 'insert'), ...full.queriesOn('facts', 'insert')]).toEqual([]);
  });

  it('adds nothing to an archived project, or to another workspace’s', async () => {
    const db = sheet();
    db.on('projects', 'select', { data: [], error: null });
    expect(await addFact(db.client, W, { projectId: P, field: 'plan', value: 'Team plan' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    const [asked] = db.queriesOn('projects');
    expect(filterValue(asked!, 'eq', 'workspace_id')).toBe(W);
    expect(filterValue(asked!, 'neq', 'status')).toBe('archived');
  });
});

describe('changing and removing a fact', () => {
  it('makes a changed line the person’s own: it no longer stands on the page it was read from', async () => {
    const db = sheet();
    db.on('facts', 'update', { data: [{ field: 'plan', value: 'Starter plan: ₹899 a month' }], error: null });
    expect(await saveFact(db.client, W, { factId: FACT, value: 'Starter plan: ₹899 a month' })).toEqual({
      ok: true,
      field: 'plan',
      value: 'Starter plan: ₹899 a month',
    });
    const [update] = db.queriesOn('facts', 'update');
    expect(update!.payload).toMatchObject({
      value: 'Starter plan: ₹899 a month',
      source: 'user',
      source_url: null,
    });
    expect(filterValue(update!, 'eq', 'workspace_id')).toBe(W);
    expect(filterValue(update!, 'eq', 'id')).toBe(FACT);
  });

  it('says so when the line is gone, and asks for nothing without one', async () => {
    const db = sheet();
    const gone = { ok: false, error: WORKSPACE_MESSAGES.factGone };
    expect(await saveFact(db.client, W, { factId: FACT, value: 'Starter plan' })).toEqual(gone);
    expect(await removeFact(db.client, W, FACT)).toEqual(gone);
    const asked = db.queriesOn('facts').length;
    expect(await saveFact(db.client, W, { factId: 'x', value: 'Starter plan' })).toEqual(gone);
    expect(await removeFact(db.client, W, null)).toEqual(gone);
    expect(await saveFact(db.client, W, { factId: FACT, value: '' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.factText,
    });
    expect(db.queriesOn('facts')).toHaveLength(asked);
  });

  it('removes one line of the workspace', async () => {
    const db = sheet();
    db.on('facts', 'delete', { data: [{ field: 'plan', value: 'Starter plan' }], error: null });
    expect(await removeFact(db.client, W, FACT)).toMatchObject({ ok: true });
    const [removed] = db.queriesOn('facts', 'delete');
    expect(filterValue(removed!, 'eq', 'workspace_id')).toBe(W);
  });
});
