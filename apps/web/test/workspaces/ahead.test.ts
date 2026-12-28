import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Reads that start before the checks of access are through (SP-05). */

const server = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('../../lib/supabase/server', () => server);
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not-found');
  },
}));

const { ahead, aheadOf } = await import('../../lib/workspaces/ahead');

const W = '6f1c2a3b-0000-4000-8000-00000000000a';

beforeEach(() => {
  vi.clearAllMocks();
  server.createClient.mockResolvedValue({ name: 'the person’s own session' });
});

describe('ahead', () => {
  it('starts at once, and gives what it read to a page that awaits it', async () => {
    const read = vi.fn(() => Promise.resolve('read'));
    const started = ahead(read);
    expect(read).toHaveBeenCalledOnce();
    await expect(started).resolves.toBe('read');
  });

  it('keeps a refusal nobody awaits from bringing the server down, and gives it to a page that does', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const started = ahead(() => Promise.reject(new Error('refused')));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(unhandled).not.toHaveBeenCalled();
      await expect(started).rejects.toThrow('refused');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('aheadOf', () => {
  it('reads with the person’s session, by the ids as the database writes them', async () => {
    const read = vi.fn(() => Promise.resolve(1));
    await aheadOf({ workspaceId: W.toUpperCase() }, read);
    expect(read).toHaveBeenCalledWith({ name: 'the person’s own session' }, { workspaceId: W });
  });

  it('asks nothing by a malformed id: the page is a 404', async () => {
    const read = vi.fn(() => Promise.resolve(1));
    await expect(aheadOf({ workspaceId: W, projectId: '1 or 1=1' }, read)).rejects.toThrow('not-found');
    expect(read).not.toHaveBeenCalled();
    expect(server.createClient).not.toHaveBeenCalled();
  });
});
