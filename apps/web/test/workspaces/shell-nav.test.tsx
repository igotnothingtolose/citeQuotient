import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

/* The menu while a page is being read (S15-76). */

const clicked = vi.hoisted(() => ({ pending: false }));
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a>,
  useLinkStatus: () => clicked,
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/w/w1/team',
  useSearchParams: () => new URLSearchParams(),
  useSelectedLayoutSegments: () => [],
}));
vi.mock('../../app/(auth)/actions', () => ({ signOut: vi.fn() }));
vi.mock('../../app/(app)/actions', () => ({ switchWorkspace: vi.fn() }));

const { Shell } = await import('../../app/(app)/shell/shell');

const workspace = {
  id: 'w1',
  name: 'Northlight',
  type: 'agency' as const,
  roleLabel: 'Owner',
  colour: '#333',
  initials: 'N',
};
const menu = () => {
  const html = renderToStaticMarkup(
    <Shell
      workspace={workspace}
      workspaces={[workspace]}
      projects={[]}
      canManageTeam
      canManageBilling
      showAudits
      brandToSetUp={false}
      projectsUsed={null}
      openAlerts={0}
      me={{ name: 'Priya', email: 'priya@northlight.example', colour: '#333', initials: 'P' }}
    >
      <p>Page</p>
    </Shell>,
  );
  return html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
};

it('marks an item only while its page is being read, and keeps the mark from screen readers', () => {
  expect(menu()).toContain('<span>Team</span><span class="opening" aria-hidden="true"></span>');
  expect(menu()).not.toContain('opening on');
  clicked.pending = true;
  expect(menu()).toContain('<span>Team</span><span class="opening on" aria-hidden="true"></span>');
});
