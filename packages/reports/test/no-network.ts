import { vi } from 'vitest';

// A report is drawn from its frozen data alone (SP-27): any fetch in these tests fails them.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: a report must not fetch anything');
});
