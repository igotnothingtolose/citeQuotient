import { vi } from 'vitest';

// No test may reach Anthropic, Google, DataForSEO or any other host (CLAUDE.md): every model call
// in these tests goes through a fake transport the test passes in.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: pass a fake transport');
});
