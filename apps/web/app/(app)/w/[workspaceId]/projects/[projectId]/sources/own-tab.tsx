import { formatCount } from '@cq/core';
import Link from 'next/link';
import type { CitationShare, OwnLine } from '../../../../../../../lib/sources/sites';
import { answersHref } from '../../../../../../../lib/tracking/filters';
import { Empty } from '../../../../../shell/parts';
import { PageAddress, type TabOf } from './gaps-tab';

const COLOURS = { up: 'var(--acc-ink)', down: 'var(--warn)', none: undefined } as const;

/** "Your cited pages": which of the client's own pages the engines already trust (F5-03). */
export function OwnTab({
  tab,
  domain,
  share,
  lines,
  days,
  windows,
}: {
  tab: TabOf;
  domain: string | null;
  share: CitationShare;
  lines: readonly OwnLine[];
  /** "last 30 days", or the days they were for a client nobody checks any more. */
  days: string;
  /** How many answers each window had. */
  windows: string;
}) {
  const { base, brand } = tab;
  return (
    <>
      <div className="statgrid mb16">
        <div className="stat">
          <div className="k">Citation share, latest check</div>
          <div className="v">{share.value}</div>
          <div className="d">{share.basis}</div>
        </div>
        <div className="stat">
          <div className="k">Pages cited, {days}</div>
          <div className="v">{formatCount(lines.length)}</div>
          <div className="d">on {domain ?? `${brand}’s sites`}</div>
        </div>
      </div>
      {lines.length === 0 ? (
        <div className="card">
          <Empty title="None of your pages is cited yet">
            No answer of these 30 days cites a page of {brand}’s. The site check says what engines look for
            and do not find there.
          </Empty>
        </div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Page</th>
                <th className="r">Answers citing it</th>
                <th className="r">Prompts</th>
                <th className="r">Engines</th>
                <th className="r">Change on the previous 30 days</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id}>
                  <td style={{ minWidth: 180 }}>
                    <PageAddress url={line.url} address={line.address} />
                  </td>
                  <td className="r num">
                    <Link href={answersHref(base, { source: line.id })}>{formatCount(line.answers)}</Link>
                  </td>
                  <td className="r num">{formatCount(line.prompts)}</td>
                  <td className="r num">{line.engines}</td>
                  <td className="r">
                    <span className="num" style={{ color: COLOURS[line.direction] }}>
                      {line.change}
                    </span>
                    {line.verdict === '' ? null : <div className="small muted">{line.verdict}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted mt12">
        {windows} These are the pages engines already trust. A page that’s cited but doesn’t name {brand} in
        its key passage shows up as “cited but not named” in{' '}
        <Link href={answersHref(base, { flag: 'cited_not_named' })}>Answers</Link>.
      </p>
    </>
  );
}
