import { vi } from 'vitest';

// Tests hand the client a fetch of their own: nothing here may reach Slack.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: answer for Slack with a fetch of your own');
});
