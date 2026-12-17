'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState, type MouseEvent } from 'react';
import { carriedQuery } from '../../../lib/tracking/filters';
import { Icon } from './icons';

export interface ClientMenuProject {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly colour: string;
  readonly initials: string;
}

/**
 * The client switcher's menu (step 08 section 4.7, F2-15): a search box over the agency's client
 * projects; choosing one opens its overview with the same filters and dates (a prompt belongs to
 * one project, so it stays behind). Brand workspaces have no switcher.
 */
export function ClientMenu({
  base,
  projects,
  current,
  projectsUsed,
}: {
  base: string;
  projects: readonly ClientMenuProject[];
  current: string | null;
  projectsUsed?: string | null;
}) {
  const [query, setQuery] = useState('');
  const carried = carriedQuery(useSearchParams());
  const words = query.trim().toLocaleLowerCase();
  const shown =
    words === ''
      ? projects
      : projects.filter((project) => `${project.name} ${project.detail}`.toLocaleLowerCase().includes(words));
  // A choice closes the menu: the shell stays on screen while the next page loads.
  const closeOnChoice = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('a')) event.currentTarget.hidePopover();
  };

  return (
    <div
      id="client-menu"
      popover="auto"
      className="pop client-menu"
      role="menu"
      aria-label="Clients"
      onClick={closeOnChoice}
    >
      {projects.length > 0 ? (
        <div className="searchbox" style={{ margin: '4px 4px 8px' }}>
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Search clients"
            aria-label="Search clients"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      ) : null}
      <Link href={`${base}/projects`} className={current ? 'opt' : 'opt sel'} role="menuitem">
        <Icon name="grid" />
        <span>
          <b>All clients</b>
          <small>Every client project in this workspace</small>
        </span>
        <span className="r">{projects.length}</span>
      </Link>
      {projects.length > 0 ? <div className="sep" /> : null}
      {shown.map((project) => (
        <Link
          key={project.id}
          href={`${base}/projects/${project.id}${carried}`}
          className={project.id === current ? 'opt sel' : 'opt'}
          role="menuitem"
        >
          <span
            className="av sq"
            style={{ background: project.colour, width: 30, height: 30 }}
            aria-hidden="true"
          >
            {project.initials}
          </span>
          <span>
            <b>{project.name}</b>
            <small>{project.detail}</small>
          </span>
        </Link>
      ))}
      {projects.length > 0 && shown.length === 0 ? (
        <p className="muted small" style={{ padding: 10 }}>
          No client matches.
        </p>
      ) : null}
      <div className="sep" />
      <Link href={`${base}/projects/new`} className="opt" role="menuitem">
        <Icon name="plus" />
        <span>
          <b>New client project</b>
          {projectsUsed ? <small>{projectsUsed}</small> : null}
        </span>
      </Link>
    </div>
  );
}
