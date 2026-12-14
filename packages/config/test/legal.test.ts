import { describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, LEGAL_VERSIONS } from '../src/legal';

describe('legal document versions (SP-33, decision S03-15)', () => {
  it('covers the terms and the privacy policy', () => {
    expect(LEGAL_DOCUMENTS).toEqual(['terms', 'privacy']);
  });

  it.each(LEGAL_DOCUMENTS)(
    'dates the %s version as a real day, as the sign-up trigger expects',
    (document) => {
      const version = LEGAL_VERSIONS[document];
      expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${version}T00:00:00Z`).toISOString().slice(0, 10)).toBe(version);
    },
  );
});
