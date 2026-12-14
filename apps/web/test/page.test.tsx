import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ requireConsentedUser: vi.fn() }));
const access = vi.hoisted(() => ({ listMyWorkspaces: vi.fn(), homePath: vi.fn() }));
const cookie = vi.hoisted(() => ({ rememberedWorkspace: vi.fn() }));
vi.mock('../lib/auth/session', () => session);
vi.mock('../lib/workspaces/access', () => access);
vi.mock('../lib/workspaces/cookie', () => cookie);
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { default: HomePage } = await import('../app/page');

describe('home page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.requireConsentedUser.mockResolvedValue({ id: 'u1', email: 'asha@example.com', name: 'Asha Rao' });
    access.listMyWorkspaces.mockResolvedValue([{ id: 'w1' }]);
    cookie.rememberedWorkspace.mockResolvedValue('w1');
    access.homePath.mockReturnValue('/w/w1');
  });

  it('asks for a signed-in person who has agreed to the current terms (SP-33)', async () => {
    await expect(HomePage()).rejects.toThrow('redirect:/w/w1');
    expect(session.requireConsentedUser).toHaveBeenCalledWith('/');
  });

  it("opens the workspace chosen from the person's own workspaces and the remembered one", async () => {
    await expect(HomePage()).rejects.toThrow('redirect:/w/w1');
    expect(access.listMyWorkspaces).toHaveBeenCalledWith('u1');
    expect(access.homePath).toHaveBeenCalledWith([{ id: 'w1' }], 'w1');
  });
});
