import { describe, expect, it } from 'vitest';
import { namesInAnswers } from '../src/names';

const brand = (name: string, ...aliases: string[]) => ({
  name,
  spans: aliases.map((alias, index) => ({ alias, start: index * 20, end: index * 20 + alias.length })),
});

describe('the names an audit’s answers give a brand (F8-04)', () => {
  it('are the ones it was recognised by, the most used first, without its own', () => {
    const answers = [
      { brands: [brand('Corvana CRM', 'Corvana', 'corvana.com'), brand('PipeLoop', 'PipeLoop')] },
      { brands: [brand('Corvana CRM', 'Corvana', 'Corvana')] },
      { brands: [brand('Corvana CRM', 'कोर्वाना', 'Corvana CRM')] },
      { brands: [] },
    ];
    expect(namesInAnswers(answers, 'Corvana CRM', 'CRM software')).toEqual([
      'Corvana',
      'corvana.com',
      'कोर्वाना',
    ]);
  });

  it('include a name that differs only by a word of the category or the company', () => {
    const answers = [
      { brands: [brand('Zoho'), brand('Zoho CRM'), brand('Zoho Technologies')] },
      { brands: [brand('zoho crm')] },
    ];
    expect(namesInAnswers(answers, 'Zoho', 'CRM software')).toEqual(['Zoho CRM', 'Zoho Technologies']);
  });

  it('never include another company that only starts alike', () => {
    const answers = [{ brands: [brand('Plum Deluxe'), brand('Plum', 'Plum'), brand('Plumgoodness')] }];
    expect(namesInAnswers(answers, 'Plum', 'Skincare')).toEqual([]);
  });

  it('are none when the answers never name it', () => {
    expect(namesInAnswers([{ brands: [brand('PipeLoop')] }], 'Corvana', null)).toEqual([]);
  });
});
