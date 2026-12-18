import { vi } from 'vitest';

// Rendering an answer must make no outbound call (step 09 section 7): images are links, never
// loaded, and nothing is fetched. Any fetch in these tests fails them.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: rendering an answer must not fetch anything');
});
