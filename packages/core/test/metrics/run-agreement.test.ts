import { describe, expect, it } from 'vitest';
import { brandKey, runAgreement } from '../../src';
import { CLIENT, PIPELOOP, answer, cited, named } from './build';

/*
 * The evidence card's run comparison (F3-09, F3-11): "Corvana named in 2 of 3 runs; sources overlap
 * 40%", the overlap being the mean Jaccard index of cited domains over pairs of runs (step 09
 * section 4.1, item 6).
 */

const sites = (...names: string[]) => names.map((name) => cited(name));
const client = brandKey(CLIENT, 'Corvana');

describe('runAgreement', () => {
  it('gives step 06’s test vector: {a, b, c, d} and {a, b, e} overlap 0.4', () => {
    const runs = [
      answer({ run: 1, brands: [named(CLIENT)], citations: sites('a', 'b', 'c', 'd') }),
      answer({ run: 2, brands: [named(PIPELOOP)], citations: sites('a', 'b', 'e') }),
    ];
    expect(runAgreement(runs, client)).toEqual({ k: 1, of: 2, sourceOverlap: 0.4 });
  });

  it('averages every pair of runs that cite something', () => {
    const runs = [
      answer({ run: 1, brands: [named(CLIENT)], citations: sites('a', 'b', 'c', 'd') }),
      answer({ run: 2, brands: [named(CLIENT, 2)], citations: sites('a', 'b', 'e') }),
      answer({ run: 3, brands: [named(PIPELOOP)], citations: sites('a', 'b', 'c', 'd') }),
    ];
    // Pairs: 1–2 = 2/5, 1–3 = 4/4, 2–3 = 2/5; mean (0.4 + 1 + 0.4) / 3 = 0.6.
    const agreement = runAgreement(runs, client);
    expect(agreement.k).toBe(2);
    expect(agreement.of).toBe(3);
    expect(agreement.sourceOverlap).toBeCloseTo(0.6, 10);
  });

  it('leaves a run without sources out of the overlap rather than counting it as 0%', () => {
    const runs = [
      answer({ run: 1, brands: [named(CLIENT)], citations: sites('a', 'b', 'c', 'd') }),
      answer({ run: 2, brands: [named(CLIENT)], citations: [] }),
      answer({ run: 3, citations: sites('a', 'b', 'e') }),
    ];
    expect(runAgreement(runs, client)).toEqual({ k: 2, of: 3, sourceOverlap: 0.4 });
  });

  it('has no overlap when fewer than two runs cite something, and leaves out runs with no answer', () => {
    const runs = [
      answer({ run: 1, brands: [named(CLIENT)], citations: sites('a') }),
      answer({ run: 2, citations: [] }),
      answer({ run: 3, status: 'no_answer', citations: sites('a') }),
    ];
    expect(runAgreement(runs, client)).toEqual({ k: 1, of: 2, sourceOverlap: null });
  });

  it('counts a domain once per run', () => {
    const runs = [
      answer({ run: 1, citations: sites('a', 'a', 'b') }),
      answer({ run: 2, citations: sites('a', 'b', 'b') }),
    ];
    expect(runAgreement(runs, client).sourceOverlap).toBe(1);
  });
});
