import type { JsonRequest } from '@cq/extraction';
import { describe, expect, it } from 'vitest';
import { brandNames } from '../src/audit/names';
import { ScriptedModel } from './scripted-model';

// The names an audit's brands go by (step 10 sections 4.1 and 4.9; F1-01, F4-01): guided setup's
// suggestions, with nobody there to confirm them.

const CATEGORY = 'CRM software';
const failures: string[] = [];
const options = (model: ScriptedModel | null) => ({
  call: model ? (request: JsonRequest) => model.extract(request) : null,
  onFailure: (reason: string) => void failures.push(reason),
  withinMs: 5_000,
});

describe('brand names in an audit', () => {
  it('asks about every brand at once, and gives each its own spellings', async () => {
    const model = new ScriptedModel([
      {
        json: {
          names: [
            { name: 'Corvana CRM', devanagari: ['कोर्वाना सीआरएम'], generic: false },
            { name: 'Corvana', devanagari: ['कोर्वाना'], generic: false },
            { name: 'Close', devanagari: ['क्लोज़'], generic: true },
          ],
        },
      },
    ]);
    const { names, calls } = await brandNames(
      [
        { name: 'Corvana CRM', site: 'corvana.com', title: 'Corvana: CRM for small teams' },
        { name: 'Close' },
      ],
      CATEGORY,
      options(model),
    );
    expect(model.requests).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const [corvana = [], close = []] = names;
    expect(corvana.map((name) => name.alias)).toEqual(
      expect.arrayContaining(['Corvana CRM', 'Corvana', 'कोर्वाना']),
    );
    expect(corvana.map((name) => name.alias)).not.toContain('क्लोज़');
    expect(close.map((name) => name.alias)).not.toContain('कोर्वाना');
    // An everyday word counts only with its capital and a word of the category nearby (4.9).
    const spoken = close.find((name) => name.alias === 'Close');
    expect(spoken).toMatchObject({ matchCase: true, generic: true });
    expect(spoken?.contextWords.length).toBeGreaterThan(0);
    expect(corvana.find((name) => name.alias === 'Corvana')).toMatchObject({ matchCase: false });
  });

  it('without a model, a name counts only with its capitals: nobody knows which are everyday words', async () => {
    const { names, calls } = await brandNames([{ name: 'Close' }], CATEGORY, options(null));
    expect(calls).toEqual([]);
    expect(names[0]!.length).toBeGreaterThan(0);
    for (const name of names[0]!) expect(name.matchCase).toBe(/\p{Lu}/u.test(name.alias));

    failures.length = 0;
    const down = new ScriptedModel([new Error('503 overloaded')]);
    const unchecked = await brandNames([{ name: 'Close' }], CATEGORY, options(down));
    expect(failures).toEqual(['503 overloaded']);
    expect(unchecked.names[0]!.find((name) => name.alias === 'Close')).toMatchObject({ matchCase: true });
  });

  it('keeps the other spellings a rival was found under in the answers', async () => {
    const { names } = await brandNames(
      [{ name: 'Zoho CRM', answerNames: ['Zoho', 'Zoho One'] }],
      CATEGORY,
      options(null),
    );
    expect(names[0]!.map((name) => name.alias)).toEqual(
      expect.arrayContaining(['Zoho CRM', 'Zoho', 'Zoho One']),
    );
  });
});
