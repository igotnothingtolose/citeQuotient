import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ requireConsentedUser: vi.fn() }));
vi.mock('../lib/auth/session', () => session);

const { default: HomePage } = await import('../app/page');

describe('signed-in home page', () => {
  beforeEach(() => {
    session.requireConsentedUser.mockReset();
  });

  it("shows the prototype's logo and product name, who is signed in, and a way to sign out", async () => {
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'asha@example.com', name: 'Asha Rao' });
    const html = renderToStaticMarkup(await HomePage());
    expect(html).toContain('<svg');
    expect(html).toContain('AEO Platform');
    expect(html).toContain('Asha Rao (asha@example.com)');
    expect(html).toContain('Sign out');
  });

  it('asks for a signed-in person who has agreed to the current terms (SP-33)', async () => {
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'asha@example.com', name: null });
    const html = renderToStaticMarkup(await HomePage());
    expect(session.requireConsentedUser).toHaveBeenCalledWith('/');
    expect(html).toContain('<b>asha@example.com</b>');
  });
});
