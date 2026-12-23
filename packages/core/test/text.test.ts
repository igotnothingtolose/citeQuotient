import { describe, expect, it } from 'vitest';
import { cutText, storableJson, storableText } from '../src/index';

describe('text kept or sent as data', () => {
  it('drops what Postgres and the model providers refuse, and nothing else', () => {
    expect(storableText('Starter \u0000₹799 🚀 a month')).toBe('Starter ₹799 🚀 a month');
    // Half of the rocket, as cutting at a length leaves it.
    expect(storableText('Launch \ud83d')).toBe('Launch ');
    expect(storableText('\ude80 Launch')).toBe(' Launch');
    expect(storableText('कोर्वाना सीआरएम')).toBe('कोर्वाना सीआरएम');
  });

  it('drops it from JSON too, from names as well as texts, and leaves every other backslash', () => {
    const page = {
      '@type': 'Product',
      'na\u0000me': 'Corvana \ud83d',
      offers: [{ price: 799, text: '\u0000\u0000₹799 🚀', next: null, open: true }],
      path: 'C:\\u0000\\new\\ud83d',
      kept: '\\\u0000\\',
    };
    expect(storableJson(page)).toEqual({
      '@type': 'Product',
      name: 'Corvana ',
      offers: [{ price: 799, text: '₹799 🚀', next: null, open: true }],
      path: 'C:\\u0000\\new\\ud83d',
      kept: '\\\\',
    });
    expect(storableJson([])).toEqual([]);
  });

  it('cuts between characters', () => {
    expect(cutText('Launch 🚀', 8)).toBe('Launch ');
    expect(cutText('Launch 🚀', 9)).toBe('Launch 🚀');
    expect(cutText('short', 100)).toBe('short');
  });
});
