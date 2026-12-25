import { vi } from 'vitest';

// The rules only calculate: nothing here may call a payment provider or anything else.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: the billing rules must not fetch anything');
});
