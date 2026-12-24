import { vi } from 'vitest';

// The rules judge stored numbers and write words: nothing here may fetch anything.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: the alert rules must not fetch anything');
});
