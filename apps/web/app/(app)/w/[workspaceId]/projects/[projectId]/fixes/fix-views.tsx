import { FIX_STATUSES, FIX_STATUS_LABELS } from '@cq/core';
import Link from 'next/link';
import { fixesHref } from '../../../../../../../lib/sources/address';
import type { FixLine, Person } from '../../../../../../../lib/sources/fixes';
import { OwnerSelect } from './fix-owner';
import { StatusSelect } from './fix-status';

/** The list's two views (F5-09): a table whose menus set the owner and the status, and a board. */

function Tags({ line }: { line: FixLine }) {
  return (
    <>
      <span className="tag">{line.type}</span>
      {line.low ? <span className="tag">Low priority</span> : null}
      {line.isNew ? <span className="tag acc">New</span> : null}
    </>
  );
}

export function FixTable({
  base,
  workspaceId,
  lines,
  people,
}: {
  base: string;
  workspaceId: string;
  lines: readonly FixLine[];
  people: readonly Person[];
}) {
  return (
    <div className="tblwrap">
      <table className="tbl">
        <thead>
          <tr>
            <th scope="col">Fix</th>
            <th scope="col" className="r">
              Target questions
            </th>
            <th scope="col">Owner</th>
            <th scope="col">Status</th>
            <th scope="col">Due</th>
            <th scope="col">
              <span className="sr">Brief</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr key={line.id}>
              <td style={{ minWidth: 240 }}>
                <Link href={fixesHref(base, { fix: line.id })} className="rowlink strong" scroll={false}>
                  {line.title}
                </Link>
                <div className="row mt8" style={{ gap: 6 }}>
                  <Tags line={line} />
                </div>
              </td>
              <td className="r num">{line.targets}</td>
              <td>
                <OwnerSelect
                  workspaceId={workspaceId}
                  fixId={line.id}
                  title={line.title}
                  value={line.ownerValue}
                  owner={line.owner}
                  people={people}
                />
              </td>
              <td>
                <StatusSelect
                  workspaceId={workspaceId}
                  fixId={line.id}
                  title={line.title}
                  status={line.status}
                  supported={line.supported}
                  note={line.statusNote}
                />
              </td>
              <td className="small" style={{ whiteSpace: 'nowrap' }}>
                {line.status === 'won' ? 'Closed' : (line.due ?? '—')}
              </td>
              <td>
                <Link href={fixesHref(base, { fix: line.id })} className="btn sm" scroll={false}>
                  Brief<span className="sr">: {line.title}</span>
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function FixBoard({ base, lines }: { base: string; lines: readonly FixLine[] }) {
  return (
    <div className="kanban">
      {FIX_STATUSES.map((status) => {
        const column = lines.filter((line) => line.status === status);
        return (
          <section key={status} className="kcol">
            <h2>
              <span>{FIX_STATUS_LABELS[status]}</span>
              <span className="muted">{column.length}</span>
            </h2>
            {column.map((line) => (
              <Link
                key={line.id}
                href={fixesHref(base, { view: 'board', fix: line.id })}
                className="kcard"
                scroll={false}
              >
                <b>{line.title}</b>
                <span className="row small" style={{ gap: 6 }}>
                  <Tags line={line} />
                </span>
                <span className="small muted mt8" style={{ display: 'block' }}>
                  {line.owner}
                  {line.due ? ` · due ${line.due}` : ''}
                </span>
                {line.statusNote ? (
                  <span
                    className="small muted mt8"
                    style={{ display: 'block', color: line.measuring ? 'var(--acc-ink)' : undefined }}
                  >
                    {line.statusNote}
                  </span>
                ) : null}
              </Link>
            ))}
            {column.length === 0 ? (
              <p className="small muted" style={{ padding: 6 }}>
                Nothing here.
              </p>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
