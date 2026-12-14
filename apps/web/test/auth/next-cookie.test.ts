import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Stored {
  value: string;
  options?: Record<string, unknown>;
}

const jar = vi.hoisted(() => new Map<string, Stored>());
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const stored = jar.get(name);
        return stored ? { name, value: stored.value } : undefined;
      },
      set: (name: string, value: string, options?: Record<string, unknown>) => {
        jar.set(name, { value, options });
      },
      delete: (name: string) => {
        jar.delete(name);
      },
    }),
}));

const { rememberNext, takeNext } = await import('../../lib/auth/next-cookie');

describe('the next-page cookie', () => {
  beforeEach(() => {
    jar.clear();
  });

  it('remembers a path inside the app for as long as an email link lasts', async () => {
    await rememberNext('/projects/7?tab=prompts');
    expect(jar.get('cq-next')).toEqual({
      value: '/projects/7?tab=prompts',
      options: expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 900,
      }) as unknown,
    });
  });

  it('forgets rather than remembers the home page or another site', async () => {
    jar.set('cq-next', { value: '/old' });
    await rememberNext('https://evil.example');
    expect(jar.has('cq-next')).toBe(false);
    jar.set('cq-next', { value: '/old' });
    await rememberNext('/');
    expect(jar.has('cq-next')).toBe(false);
  });

  it('is used once', async () => {
    await rememberNext('/projects/7');
    await expect(takeNext()).resolves.toBe('/projects/7');
    await expect(takeNext()).resolves.toBe('/');
  });

  it('ignores a value that would leave the site, even from the cookie', async () => {
    jar.set('cq-next', { value: '//evil.example' });
    await expect(takeNext()).resolves.toBe('/');
  });
});
