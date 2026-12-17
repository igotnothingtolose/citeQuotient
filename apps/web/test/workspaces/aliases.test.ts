import { describe, expect, it } from 'vitest';
import { aliasNotice, parseAlias } from '../../lib/workspaces/aliases';

// The Aliases card's input and what it says after a change (step 08 section 4.2; F2-03).

describe('an alias as typed', () => {
  it('tidies spaces, keeps Devanagari, and refuses empty, long or multi-line names', () => {
    expect(parseAlias('  Halvex   One ')).toBe('Halvex One');
    expect(parseAlias('कोर्वाना')).toBe('कोर्वाना');
    expect(parseAlias('   ')).toBeNull();
    expect(parseAlias('x'.repeat(121))).toBeNull();
    expect(parseAlias('x'.repeat(120))).toHaveLength(120);
    expect(parseAlias('Halvex\u0007')).toBeNull();
    expect(parseAlias(null)).toBeNull();
  });
});

describe('what the Aliases card says', () => {
  it('names the prompts that moved, and where the series restart', () => {
    expect(aliasNotice('added', { alias: 'Halvex One', branded: 1, unbranded: 0 })).toBe(
      'Added “Halvex One”. 1 prompt now names the client and leaves the headline numbers, from the next check. The headline series restart there, marked on the chart.',
    );
    expect(aliasNotice('removed', { alias: 'Halvex', branded: 0, unbranded: 2 })).toBe(
      'Removed “Halvex”. 2 prompts no longer name the client and join the headline numbers, from the next check. The headline series restart there, marked on the chart.',
    );
    expect(aliasNotice('added', { alias: 'Halvex', branded: 0, unbranded: 0 })).toBe(
      'Added “Halvex”. No prompt changed. Past answers are matched again with the client’s names.',
    );
  });
});
