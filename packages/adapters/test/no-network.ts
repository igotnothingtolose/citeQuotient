import { vi } from 'vitest';

// No test may reach DataForSEO or any other host (CLAUDE.md, decision S02-01): every API call in
// these tests goes through a fake fetch passed in by the test itself.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: pass a fake fetch');
});
