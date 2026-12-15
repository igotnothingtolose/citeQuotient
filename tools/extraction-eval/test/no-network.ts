import { vi } from 'vitest';

// No test may reach Anthropic, Google or any other host (S05-04): the model test spends money,
// so only the founders run it, and every test here uses a fake model.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: use a fake model');
});
