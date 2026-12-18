import { describe, expect, it } from 'vitest';
import type { MetricAnswer, MetricBrand } from '@cq/core';
import { foundRivals, rivalNames, rivalSites } from '../src/rivals';

const named = (name: string, position: number, role: MetricBrand['role'] = 'unknown'): MetricBrand => ({
  key: role === 'client' ? 'corvana' : `name:${name.toLowerCase()}`,
  brand_id: role === 'client' ? 'corvana' : null,
  name,
  role,
  position,
  sentiment: null,
});

const answer = (run: number, ...brands: MetricBrand[]): MetricAnswer => ({
  prompt_id: 'q1',
  engine: 'chatgpt',
  run,
  status: 'ok',
  extraction: 'complete',
  model_label: 'gpt-6',
  brands,
  citations: [],
});

describe('rivals as typed (F1-01)', () => {
  it('are tidied, kept once each and at most five, the prospect left out', () => {
    expect(
      rivalNames([' PipeLoop ', 'pipeloop', 'Briskly', '', 'Corvana', 'A1', 'B2', 'C3', 'D4'], (name) =>
        name.startsWith('Corvana'),
      ),
    ).toEqual(['PipeLoop', 'Briskly', 'A1', 'B2', 'C3']);
  });
});

describe('rivals found in the answers (F1-17: none given)', () => {
  it('are the five brands named in most answers, never the prospect', () => {
    const names = ['PipeLoop', 'Briskly', 'Salesmint', 'Ledgerly', 'Quillbase', 'Dealnest', 'Orbitrack'];
    const answers = [1, 2, 3, 4, 5, 6, 7].map((run) =>
      answer(
        run,
        named('Corvana', 1, 'client'),
        // PipeLoop in 7 answers, Briskly in 6, down to Orbitrack in 1.
        ...names.filter((_, index) => run > index).map((name, index) => named(name, index + 2)),
      ),
    );
    const rivals = foundRivals(answers, 'corvana');
    expect(rivals.map((rival) => rival.name)).toEqual(names.slice(0, 5));
    expect(rivals.map((rival) => rival.answers)).toEqual([7, 6, 5, 4, 3]);
  });

  it('are one brand each, however the answers spell it', () => {
    const answers = [
      answer(1, named('Zoho CRM', 1), named('HubSpot', 2)),
      answer(2, named('Zoho', 1), named('HubSpot CRM', 2)),
      // Both spellings in one answer are one mention.
      answer(3, named('Zoho CRM', 1), named('Zoho', 2)),
      answer(4, named('Zoho CRM', 1)),
    ];
    expect(foundRivals(answers, 'corvana', 'CRM software')).toEqual([
      { name: 'Zoho CRM', names: ['Zoho CRM', 'Zoho'], answers: 4 },
      { name: 'HubSpot', names: ['HubSpot', 'HubSpot CRM'], answers: 2 },
    ]);
    // Outside the category the word is part of the name.
    expect(foundRivals(answers, 'corvana', 'accounting software').map((rival) => rival.name)).toEqual([
      'Zoho CRM',
      'Zoho',
      'HubSpot',
      'HubSpot CRM',
    ]);
  });

  it('keep a brand named once only when there are few', () => {
    expect(foundRivals([answer(1, named('PipeLoop', 1))], 'corvana').map((rival) => rival.name)).toEqual([
      'PipeLoop',
    ]);
    expect(foundRivals([answer(1)], 'corvana')).toEqual([]);
  });
});

describe('a rival’s own sites', () => {
  const rivals = [
    { id: 'p', name: 'PipeLoop' },
    { id: 'z', name: 'Zoho CRM' },
    { id: 'x', name: 'X' },
  ];

  it('are the cited sites named like the rival', () => {
    expect(
      rivalSites(
        rivals,
        ['pipeloop.com', 'pipeloopcrm.com', 'pipeloop-reviews.com', 'zoho.com', 'zohocrm.com', 'x.com'],
        'CRM software',
      ),
    ).toEqual([
      { site: 'pipeloop.com', rivalId: 'p' },
      { site: 'pipeloopcrm.com', rivalId: 'p' },
      { site: 'zoho.com', rivalId: 'z' },
      { site: 'zohocrm.com', rivalId: 'z' },
    ]);
  });
});
