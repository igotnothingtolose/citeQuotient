import { vi } from 'vitest';

// Tests hand the client a fetch of their own: nothing here may reach a payment provider.
vi.stubGlobal('fetch', () => {
  throw new Error('network access is disabled in tests: answer for Razorpay with a fetch of your own');
});
