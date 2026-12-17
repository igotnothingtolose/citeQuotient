import { describe, expect, it } from 'vitest';
import type { CitedDomainRow, DomainLabelRow } from '../../lib/supabase/database';
import {
  CITED_DOMAINS_LIMIT,
  choiceValue,
  classWords,
  domainLabelsView,
  labelNotice,
  parseLabelChoice,
  parseLabelDomain,
  removeDomainLabel,
  setDomainLabel,
  type DomainLabels,
} from '../../lib/workspaces/domain-labels';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue } from './fake-db';

/*
 * Domain labels (step 09 section 4.6; F3-14): what is checked before the database is asked, what
 * is written, and what the card shows. The database's own rules (RLS, the trigger that asks step
 * 05 to classify past answers again) are tested in packages/db and the worker.
 */

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const OTHER_WS = '6f1c2a3b-0000-4000-8000-000000000009';
const PROJECT = '7a2b3c4d-0000-4000-8000-000000000002';
const CLIENT = 'b0000000-0000-4000-8000-000000000004';
const PIPELOOP = 'b0000000-0000-4000-8000-000000000001';
const BRISKLY = 'b0000000-0000-4000-8000-000000000002';
const LABEL = 'd0000000-0000-4000-8000-000000000001';

const brands = [
  { id: BRISKLY, name: 'Briskly', role: 'rival' as const },
  { id: CLIENT, name: 'Corvana', role: 'client' as const },
  { id: PIPELOOP, name: 'PipeLoop', role: 'rival' as const },
];

function label(domain: string, overrides: Partial<DomainLabelRow> = {}): DomainLabelRow {
  return {
    id: LABEL,
    workspace_id: WS,
    project_id: PROJECT,
    domain,
    class: 'third_party',
    brand_id: null,
    subtype: 'marketplace',
    created_at: '2026-12-10T09:00:00Z',
    ...overrides,
  };
}

function cited(site: string, overrides: Partial<CitedDomainRow> = {}): CitedDomainRow {
  return {
    site,
    class: 'third_party',
    brand_id: null,
    subtype: null,
    classified_by: 'default',
    answers: 3,
    urls: 4,
    ...overrides,
  };
}

/** A project in the workspace, with its brands and labels. */
function projectDb(labels: DomainLabelRow[] = []) {
  const db = fakeDb();
  db.on('projects', 'select', { data: [{ id: PROJECT, workspace_id: WS }], error: null });
  db.on('brands', 'select', { data: brands, error: null });
  db.on('project_domain_labels', 'select', { data: labels, error: null });
  db.on('project_domain_labels', 'insert', { data: [{ id: LABEL }], error: null });
  db.on('project_domain_labels', 'update', { data: [{ id: LABEL }], error: null });
  db.onRpc('cited_domains', { data: [], error: null });
  db.on('extraction_recomputes', 'select', { data: [], error: null });
  return db;
}

describe('a domain as typed (section 4.6)', () => {
  it('keeps the host in lower case, without its scheme, path or "www."', () => {
    expect(parseLabelDomain('https://www.PipeLoop.com/pricing?x=1')).toBe('pipeloop.com');
    expect(parseLabelDomain('  blog.corvana.com ')).toBe('blog.corvana.com');
    expect(parseLabelDomain('http://g2.com:8080/')).toBe('g2.com');
    expect(parseLabelDomain('Corvana.co.in.')).toBe('corvana.co.in');
    expect(parseLabelDomain('www.amazon.in')).toBe('amazon.in');
  });

  it('refuses what is not a domain', () => {
    for (const value of ['', '   ', 'corvana', 'not a domain.com', 'javascript:alert(1)', 'ftp//x', null, 42])
      expect(parseLabelDomain(value)).toBeNull();
    expect(parseLabelDomain(['corvana.com'])).toBeNull();
    expect(parseLabelDomain(`${'a'.repeat(300)}.com`)).toBeNull();
    expect(parseLabelDomain('-corvana.com')).toBeNull();
  });
});

describe('the label picked', () => {
  const rivals = [PIPELOOP, BRISKLY];

  it('reads a class, a rival of the project or a third-party sub-type', () => {
    expect(parseLabelChoice('own', rivals)).toEqual({ class: 'own', brandId: null, subtype: null });
    expect(parseLabelChoice('community', rivals)).toEqual({
      class: 'community',
      brandId: null,
      subtype: null,
    });
    expect(parseLabelChoice('third_party', rivals)).toEqual({
      class: 'third_party',
      brandId: null,
      subtype: null,
    });
    expect(parseLabelChoice('third_party:marketplace', rivals)).toEqual({
      class: 'third_party',
      brandId: null,
      subtype: 'marketplace',
    });
    expect(parseLabelChoice(`rival:${PIPELOOP}`, rivals)).toEqual({
      class: 'rival',
      brandId: PIPELOOP,
      subtype: null,
    });
  });

  it('refuses a rival of another project, a sub-type on the wrong class and unknown values', () => {
    for (const value of [
      `rival:${CLIENT}`,
      'rival',
      'rival:',
      'own:marketplace',
      'community:news',
      'third_party:blog',
      'ignore',
      'business_profile',
      '',
      null,
    ])
      expect(parseLabelChoice(value, rivals)).toBeNull();
  });

  it('round-trips through the picker, and reads as the card says it', () => {
    for (const value of ['own', 'community', 'third_party', 'third_party:news', `rival:${BRISKLY}`]) {
      const choice = parseLabelChoice(value, rivals)!;
      expect(choiceValue(choice)).toBe(value);
    }
    const name = (id: string) => brands.find((brand) => brand.id === id)?.name;
    expect(classWords({ class: 'rival', brandId: PIPELOOP, subtype: null }, name)).toBe('Rival · PipeLoop');
    expect(classWords({ class: 'rival', brandId: null, subtype: null }, name)).toBe('Rival');
    expect(classWords({ class: 'third_party', brandId: null, subtype: 'review_site' }, name)).toBe(
      'Third party · review site',
    );
    expect(classWords({ class: 'own', brandId: null, subtype: null }, name)).toBe('Own');
  });
});

describe('labelling a domain (F3-14)', () => {
  it('adds a label to the project with the person’s session', async () => {
    const db = projectDb();
    const outcome = await setDomainLabel(db.client, WS, {
      projectId: PROJECT,
      domain: 'https://www.Amazon.in/s?k=crm',
      choice: 'third_party:marketplace',
    });
    expect(outcome).toEqual({
      ok: true,
      domain: 'amazon.in',
      words: 'Third party · marketplace',
      removed: false,
    });
    const [insert] = db.queriesOn('project_domain_labels', 'insert');
    expect(insert!.payload).toEqual({
      workspace_id: WS,
      project_id: PROJECT,
      domain: 'amazon.in',
      class: 'third_party',
      brand_id: null,
      subtype: 'marketplace',
    });
    expect(db.queriesOn('project_domain_labels', 'update')).toEqual([]);
    expect(labelNotice(outcome as Extract<typeof outcome, { ok: true }>)).toBe(
      'amazon.in now counts as Third party · marketplace. Past answers are being updated; the numbers follow.',
    );
  });

  it('changes the label a domain already has, never its domain', async () => {
    const db = projectDb([label('pipeloop.com', { class: 'rival', brand_id: PIPELOOP, subtype: null })]);
    const outcome = await setDomainLabel(db.client, WS, {
      projectId: PROJECT,
      domain: 'pipeloop.com',
      choice: 'third_party',
    });
    expect(outcome).toMatchObject({ ok: true, words: 'Third party' });
    const [update] = db.queriesOn('project_domain_labels', 'update');
    expect(update!.payload).toEqual({ class: 'third_party', brand_id: null, subtype: null });
    expect(filterValue(update!, 'eq', 'id')).toBe(LABEL);
    expect(db.queriesOn('project_domain_labels', 'insert')).toEqual([]);
  });

  it('labels a rival’s domain as that rival', async () => {
    const db = projectDb();
    const outcome = await setDomainLabel(db.client, WS, {
      projectId: PROJECT,
      domain: 'briskly.io',
      choice: `rival:${BRISKLY}`,
    });
    expect(outcome).toMatchObject({ ok: true, words: 'Rival · Briskly' });
    expect(db.queriesOn('project_domain_labels', 'insert')[0]!.payload).toMatchObject({
      class: 'rival',
      brand_id: BRISKLY,
      subtype: null,
    });
  });

  it('refuses a bad domain or label before asking the database', async () => {
    const db = projectDb();
    expect(
      await setDomainLabel(db.client, WS, { projectId: PROJECT, domain: 'corvana', choice: 'own' }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.labelDomain });
    expect(
      await setDomainLabel(db.client, WS, {
        projectId: PROJECT,
        domain: 'corvana.com',
        choice: `rival:${CLIENT}`,
      }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.labelChoice });
    expect(
      await setDomainLabel(db.client, WS, { projectId: 'x', domain: 'corvana.com', choice: 'own' }),
    ).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    expect(db.queriesOn('project_domain_labels', 'insert')).toEqual([]);
  });

  it('refuses a project of another workspace, or one the person cannot see', async () => {
    const db = projectDb();
    expect(
      await setDomainLabel(db.client, OTHER_WS, { projectId: PROJECT, domain: 'corvana.com', choice: 'own' }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    const hidden = projectDb();
    hidden.on('projects', 'select', { data: [], error: null });
    expect(
      await setDomainLabel(hidden.client, WS, { projectId: PROJECT, domain: 'corvana.com', choice: 'own' }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.projectNotFound });
    expect([
      ...db.queriesOn('project_domain_labels', 'insert'),
      ...hidden.queriesOn('project_domain_labels', 'insert'),
    ]).toEqual([]);
  });

  it('says when another person changed the labels meanwhile', async () => {
    const db = projectDb();
    db.on('project_domain_labels', 'insert', {
      data: null,
      error: { code: '23505', message: 'duplicate key value violates unique constraint' },
    });
    expect(
      await setDomainLabel(db.client, WS, {
        projectId: PROJECT,
        domain: 'g2.com',
        choice: 'third_party:review_site',
      }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.labelChanged });
    // A label removed between reading and changing it: nothing is updated.
    const gone = projectDb([label('g2.com')]);
    gone.on('project_domain_labels', 'update', { data: [], error: null });
    expect(
      await setDomainLabel(gone.client, WS, {
        projectId: PROJECT,
        domain: 'g2.com',
        choice: 'third_party:news',
      }),
    ).toEqual({ ok: false, error: WORKSPACE_MESSAGES.labelChanged });
  });
});

describe('removing a label', () => {
  it('deletes it in this workspace’s project, and the usual rules apply again', async () => {
    const db = projectDb();
    db.on('project_domain_labels', 'delete', { data: [{ domain: 'pipeloop.com' }], error: null });
    const outcome = await removeDomainLabel(db.client, WS, { projectId: PROJECT, labelId: LABEL });
    expect(outcome).toEqual({ ok: true, domain: 'pipeloop.com', words: 'its own rules', removed: true });
    const [remove] = db.queriesOn('project_domain_labels', 'delete');
    expect(filterValue(remove!, 'eq', 'id')).toBe(LABEL);
    expect(filterValue(remove!, 'eq', 'project_id')).toBe(PROJECT);
    expect(filterValue(remove!, 'eq', 'workspace_id')).toBe(WS);
    expect(labelNotice(outcome as Extract<typeof outcome, { ok: true }>)).toBe(
      'pipeloop.com is classified by the usual rules again. Past answers are being updated; the numbers follow.',
    );
  });

  it('says so when the label is already gone', async () => {
    const db = projectDb();
    db.on('project_domain_labels', 'delete', { data: [], error: null });
    expect(await removeDomainLabel(db.client, WS, { projectId: PROJECT, labelId: LABEL })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.labelChanged,
    });
    expect(await removeDomainLabel(db.client, WS, { projectId: PROJECT, labelId: 'nope' })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.labelChanged,
    });
  });
});

describe('what the Domain labels card shows', () => {
  const known: DomainLabels = {
    workspaceId: WS,
    brands,
    labels: [label('amazon.in')],
    cited: [
      cited('bestcrmguide.in', { answers: 9, urls: 12 }),
      cited('pipeloop.com', { class: 'rival', brand_id: PIPELOOP, classified_by: 'rival_domain' }),
      cited('corvana.com', { class: 'own', brand_id: CLIENT, classified_by: 'own_domain' }),
      cited('reddit.com', { class: 'community', classified_by: 'community_list' }),
      cited('g2.com', { subtype: 'review_site', classified_by: 'source_list' }),
      cited('amazon.in', { subtype: 'marketplace', classified_by: 'label' }),
    ],
    recompute: null,
  };

  it('lists every cited domain with its class and the rule behind it', () => {
    const view = domainLabelsView(known, undefined);
    expect(view.cited.map((row) => [row.site, row.words, row.why, row.answers])).toEqual([
      ['bestcrmguide.in', 'Third party', 'On no list: third party', 9],
      ['pipeloop.com', 'Rival · PipeLoop', 'Rival domain', 3],
      ['corvana.com', 'Own', 'Project domain', 3],
      ['reddit.com', 'Community', 'Community list', 3],
      ['g2.com', 'Third party · review site', 'Known sites list', 3],
      ['amazon.in', 'Third party · marketplace', 'Your label', 3],
    ]);
    expect(view.cited.find((row) => row.site === 'corvana.com')!.own).toBe(true);
    expect(view.labels).toEqual([{ id: LABEL, domain: 'amazon.in', words: 'Third party · marketplace' }]);
    expect(view.start).toBeNull();
    expect(view.capped).toBe(false);
    const many = Array.from({ length: CITED_DOMAINS_LIMIT }, (_, index) => cited(`site${index}.com`));
    expect(domainLabelsView({ ...known, cited: many }, undefined).capped).toBe(true);
  });

  it('offers the four classes, each of the project’s rivals and the third-party sub-types, no more', () => {
    expect(domainLabelsView(known, undefined).options).toEqual([
      { value: 'own', label: 'Own (Corvana)' },
      { value: `rival:${BRISKLY}`, label: 'Rival · Briskly' },
      { value: `rival:${PIPELOOP}`, label: 'Rival · PipeLoop' },
      { value: 'community', label: 'Community' },
      { value: 'third_party', label: 'Third party' },
      { value: 'third_party:review_site', label: 'Third party · review site' },
      { value: 'third_party:news', label: 'Third party · news' },
      { value: 'third_party:directory', label: 'Third party · directory' },
      { value: 'third_party:marketplace', label: 'Third party · marketplace' },
    ]);
  });

  it('opens on the domain an evidence card’s "Relabel" names, with its class now', () => {
    expect(domainLabelsView(known, 'pipeloop.com').start).toEqual({
      domain: 'pipeloop.com',
      choice: `rival:${PIPELOOP}`,
    });
    expect(domainLabelsView(known, 'amazon.in').start).toEqual({
      domain: 'amazon.in',
      choice: 'third_party:marketplace',
    });
    expect(domainLabelsView(known, 'new-site.com').start).toEqual({
      domain: 'new-site.com',
      choice: 'third_party',
    });
    expect(domainLabelsView(known, ['a.com', 'b.com']).start).toBeNull();
    expect(domainLabelsView(known, '<script>').start).toBeNull();
  });

  it('says whether past answers are being updated, or when they last were', () => {
    const running = domainLabelsView(
      {
        ...known,
        recompute: {
          id: 4,
          workspace_id: WS,
          project_id: PROJECT,
          needs_llm: false,
          reasons: ['project_domain_labels'],
          requested_at: '2026-12-17T09:00:00Z',
          started_at: null,
          finished_at: null,
          extractions_updated: null,
        },
      },
      undefined,
    );
    expect(running.recompute).toEqual({ running: true, at: '2026-12-17T09:00:00Z', updated: null });
    const done = domainLabelsView(
      {
        ...known,
        recompute: {
          id: 4,
          workspace_id: WS,
          project_id: PROJECT,
          needs_llm: false,
          reasons: ['project_domain_labels'],
          requested_at: '2026-12-17T09:00:00Z',
          started_at: '2026-12-17T09:01:00Z',
          finished_at: '2026-12-17T09:01:04Z',
          extractions_updated: 12,
        },
      },
      undefined,
    );
    expect(done.recompute).toEqual({ running: false, at: '2026-12-17T09:01:04Z', updated: 12 });
  });
});
