import { vi } from 'vitest';

// The rules read what the worker fetched: a page, a model and a price are always handed in.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: @cq/source-gaps has no I/O');
});
