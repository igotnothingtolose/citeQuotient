'use client';

import { Logo, PRODUCT } from '@cq/ui';
import Link from 'next/link';
import { usePathname, useSelectedLayoutSegments } from 'next/navigation';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { signOut } from '../../(auth)/actions';
import { switchWorkspace } from '../actions';
import { Icon, type IconName } from './icons';

/**
 * The app shell (step 03 section 4.7), laid out like the prototype: the sidebar with the workspace
 * button and navigation, the top bar with the client switcher and the account menu. Sections that
 * later steps build show empty states until then. Menus are native popovers: they close on Escape
 * and on a click elsewhere without any script of ours.
 */

export interface ShellWorkspace {
  readonly id: string;
  readonly name: string;
  readonly type: 'agency' | 'brand';
  readonly roleLabel: string;
  /** The current workspace's plan, as the prototype shows it under the name: "Trial · 14 days left". */
  readonly planLabel?: string;
  readonly colour: string;
  readonly initials: string;
}

export interface ShellProject {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly colour: string;
  readonly initials: string;
}

export interface ShellProps {
  readonly workspace: ShellWorkspace;
  readonly workspaces: readonly ShellWorkspace[];
  readonly projects: readonly ShellProject[];
  readonly canManageTeam: boolean;
  readonly canManageBilling: boolean;
  /** "3 of 5 projects used on Agency Starter", under the client menu's "New client project". */
  readonly projectsUsed?: string | null;
  readonly me: {
    readonly name: string;
    readonly email: string;
    readonly colour: string;
    readonly initials: string;
  };
  readonly banner?: ReactNode;
  readonly children: ReactNode;
}

const PROJECT_PAGES: ReadonlyArray<readonly [segment: string, label: string, icon: IconName]> = [
  ['', 'Overview', 'chart'],
  ['prompts', 'Prompts', 'list'],
  ['fixes', 'Fix list', 'checksq'],
  ['reports', 'Reports', 'file'],
  ['setup', 'Project setup', 'sliders'],
];

function NavLink({
  href,
  label,
  icon,
  current,
}: {
  href: string;
  label: string;
  icon: IconName;
  current: string;
}) {
  return (
    <Link href={href} aria-current={current === href ? 'page' : undefined}>
      <Icon name={icon} />
      <span>{label}</span>
    </Link>
  );
}

function Avatar({
  colour,
  text,
  size = 32,
  square = false,
}: {
  colour: string;
  text: string;
  size?: number;
  square?: boolean;
}) {
  return (
    <span
      className={square ? 'av sq' : 'av'}
      style={{ background: colour, width: size, height: size }}
      aria-hidden="true"
    >
      {text}
    </span>
  );
}

export function Shell(props: ShellProps) {
  const { workspace, projects } = props;
  const pathname = usePathname();
  const segments = useSelectedLayoutSegments();
  const [navOpen, setNavOpen] = useState(false);
  // On a phone the sidebar slides over the page; following a link closes it.
  const closeOnLink = (event: MouseEvent<HTMLElement>) => {
    if (event.target instanceof Element && event.target.closest('a')) setNavOpen(false);
  };

  const base = `/w/${workspace.id}`;
  const agency = workspace.type === 'agency';
  const routeProject = segments[0] === 'projects' && segments[1] ? segments[1] : null;
  // A brand workspace has one project and no client switcher: its pages are always "Your brand".
  const project = agency ? projects.find((candidate) => candidate.id === routeProject) : projects[0];
  const projectBase = project ? `${base}/projects/${project.id}` : null;
  const section =
    project && routeProject ? PROJECT_PAGES.find(([segment]) => segment === (segments[2] ?? '')) : undefined;

  const workspaceMenu = (
    <div id="ws-menu" popover="auto" className="pop ws-menu" role="menu" aria-label="Workspaces">
      <p className="small muted head">Your workspaces</p>
      {props.workspaces.map((candidate) => (
        <form key={candidate.id} action={switchWorkspace}>
          <input type="hidden" name="workspaceId" value={candidate.id} />
          <button type="submit" className={candidate.id === workspace.id ? 'opt sel' : 'opt'} role="menuitem">
            <Avatar colour={candidate.colour} text={candidate.initials} size={30} square />
            <span>
              <b>{candidate.name}</b>
              <small>
                {candidate.type === 'agency' ? 'Agency' : 'Brand'} · {candidate.roleLabel}
              </small>
            </span>
            {candidate.id === workspace.id ? (
              <span className="r">
                <Icon name="check" size={16} />
              </span>
            ) : null}
          </button>
        </form>
      ))}
      <div className="sep" />
      <Link href="/workspaces/new" className="opt" role="menuitem">
        <Icon name="plus" />
        <span>
          <b>Create a workspace</b>
          <small>For another agency or brand</small>
        </span>
      </Link>
    </div>
  );

  const clientMenu = agency ? (
    <div id="client-menu" popover="auto" className="pop client-menu" role="menu" aria-label="Clients">
      <Link href={`${base}/projects`} className={project ? 'opt' : 'opt sel'} role="menuitem">
        <Icon name="grid" />
        <span>
          <b>All clients</b>
          <small>Every client project in this workspace</small>
        </span>
        <span className="r">{projects.length}</span>
      </Link>
      {projects.length > 0 ? <div className="sep" /> : null}
      {projects.map((candidate) => (
        <Link
          key={candidate.id}
          href={`${base}/projects/${candidate.id}`}
          className={candidate.id === project?.id ? 'opt sel' : 'opt'}
          role="menuitem"
        >
          <Avatar colour={candidate.colour} text={candidate.initials} size={30} square />
          <span>
            <b>{candidate.name}</b>
            <small>{candidate.detail}</small>
          </span>
        </Link>
      ))}
      <div className="sep" />
      <Link href={`${base}/projects/new`} className="opt" role="menuitem">
        <Icon name="plus" />
        <span>
          <b>New client project</b>
          {props.projectsUsed ? <small>{props.projectsUsed}</small> : null}
        </span>
      </Link>
    </div>
  ) : null;

  const userMenu = (
    <div id="user-menu" popover="auto" className="pop user-menu" role="menu" aria-label="Account">
      <div className="row nowrap head">
        <Avatar colour={props.me.colour} text={props.me.initials} size={36} />
        <span>
          <b>{props.me.name}</b>
          <br />
          <small className="muted">{props.me.email}</small>
        </span>
      </div>
      <div className="sep" />
      {props.canManageTeam ? (
        <Link href={`${base}/team`} className="opt" role="menuitem">
          <Icon name="users" />
          <span>Team and roles</span>
        </Link>
      ) : null}
      {props.canManageBilling ? (
        <Link href={`${base}/billing`} className="opt" role="menuitem">
          <Icon name="card" />
          <span>Usage and billing</span>
        </Link>
      ) : null}
      <Link href={`${base}/settings`} className="opt" role="menuitem">
        <Icon name="sliders" />
        <span>Workspace settings</span>
      </Link>
      <div className="sep" />
      <form action={signOut}>
        <button type="submit" className="opt" role="menuitem">
          <Icon name="logout" />
          <span>Sign out</span>
        </button>
      </form>
    </div>
  );

  return (
    <>
      <div className="shell">
        <aside
          className={navOpen ? 'side open' : 'side'}
          id="side"
          aria-label="Main navigation"
          onClick={closeOnLink}
        >
          <div className="brand">
            <Logo size={26} />
            <span>{PRODUCT.name}</span>
          </div>
          <button type="button" className="ws" popoverTarget="ws-menu" aria-haspopup="menu">
            <Avatar colour={workspace.colour} text={workspace.initials} square />
            <span className="grow">
              <b>{workspace.name}</b>
              <small>
                {agency ? 'Agency' : 'Brand'} · {workspace.planLabel ?? workspace.roleLabel}
              </small>
            </span>
            <Icon name="down" size={16} />
          </button>
          <nav className="nav">
            {agency ? (
              <>
                <NavLink href={`${base}/projects`} label="All clients" icon="grid" current={pathname} />
                <NavLink href={`${base}/audits`} label="Audits" icon="zap" current={pathname} />
              </>
            ) : null}
            <NavLink href={`${base}/alerts`} label="Alerts" icon="bell" current={pathname} />
            {project && projectBase ? (
              <>
                <h6>{agency ? project.name : 'Your brand'}</h6>
                {PROJECT_PAGES.map(([segment, label, icon]) => (
                  <NavLink
                    key={label}
                    href={segment ? `${projectBase}/${segment}` : projectBase}
                    label={label}
                    icon={icon}
                    current={pathname}
                  />
                ))}
              </>
            ) : null}
            <h6>Workspace</h6>
            {props.canManageTeam ? (
              <NavLink href={`${base}/team`} label="Team" icon="users" current={pathname} />
            ) : null}
            {props.canManageBilling ? (
              <NavLink href={`${base}/billing`} label="Usage and billing" icon="card" current={pathname} />
            ) : null}
            <NavLink href={`${base}/settings`} label="Settings" icon="sliders" current={pathname} />
          </nav>
          <div className="side-foot">
            <div className="me">
              <Avatar colour={props.me.colour} text={props.me.initials} />
              <span>
                <b>{props.me.name}</b>
                <small>{workspace.roleLabel}</small>
              </span>
            </div>
            <p className="fine">
              <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link> ·{' '}
              <Link href="/contact">Contact</Link>
            </p>
          </div>
        </aside>
        <div className="main">
          <header className="top">
            <button
              type="button"
              className="iconbtn menu-btn"
              aria-label="Open navigation"
              aria-controls="side"
              aria-expanded={navOpen}
              onClick={() => setNavOpen((open) => !open)}
            >
              <Icon name="menu" size={20} />
            </button>
            {agency ? (
              <button type="button" className="switch" popoverTarget="client-menu" aria-haspopup="menu">
                <span className={project ? 'dot' : 'dot all'} />
                <span>{project ? project.name : 'All clients'}</span>
                <Icon name="down" size={16} />
              </button>
            ) : (
              <span className="switch static">
                <span className="dot" />
                <span>{project ? project.name : workspace.name}</span>
              </span>
            )}
            <span className="crumb hide-sm">{section ? section[1] : ''}</span>
            <span className="grow" />
            <Link href={`${base}/alerts`} className="iconbtn" aria-label="Alerts">
              <Icon name="bell" size={19} />
            </Link>
            <button type="button" className="iconbtn" popoverTarget="user-menu" aria-label="Account menu">
              <Avatar colour={props.me.colour} text={props.me.initials} size={30} />
            </button>
          </header>
          <main className="content" id="content">
            {props.banner}
            {props.children}
          </main>
        </div>
      </div>
      <button
        type="button"
        className={navOpen ? 'scrim on' : 'scrim'}
        aria-label="Close navigation"
        tabIndex={navOpen ? 0 : -1}
        onClick={() => setNavOpen(false)}
      />
      {workspaceMenu}
      {clientMenu}
      {userMenu}
    </>
  );
}
