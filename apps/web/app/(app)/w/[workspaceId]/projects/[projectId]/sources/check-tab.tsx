import { STALE_AFTER_MONTHS, formatCount } from '@cq/core';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatDate } from '../../../../../../../lib/format';
import { fixHref } from '../../../../../../../lib/sources/address';
import type { Asked, FixPill } from '../../../../../../../lib/sources/gaps';
import type { Mark, SiteCheckView } from '../../../../../../../lib/sources/site-check';
import { siteCheckAction } from '../../../../../actions';
import { ActionButton } from '../../../../../shell/action-button';
import { Icon } from '../../../../../shell/icons';
import { Empty, Notice } from '../../../../../shell/parts';
import { RefreshEvery } from '../../../../../shell/refresh-every';
import { PageAddress, type TabOf } from './gaps-tab';

function MarkPill({ mark }: { mark: Mark }) {
  return (
    <span className={`pill ${mark.pill}`}>
      <Icon name={mark.icon} size={13} />
      {mark.text}
    </span>
  );
}

function OpenFix({ base, fix, about }: { base: string; fix: FixPill | null; about: string }) {
  return fix ? (
    <Link href={fixHref(base, fix.id)} className="small">
      Open the fix<span className="sr"> for {about}</span>
    </Link>
  ) : null;
}

function Card({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="card">
      <div className="card-h">
        <div className="t">
          <h3>{title}</h3>
          <p>{sub}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

/** The monthly check of the client's own site (F5-07, F5-08). */
export function CheckTab({
  tab,
  domain,
  check,
  next,
  asked,
}: {
  tab: TabOf;
  domain: string | null;
  /** Null before the first check. */
  check: { readonly checkedAt: string; readonly pages: number; readonly view: SiteCheckView } | null;
  /** When the schedule checks next; null for a client that is not tracked: paused, or its trial over. */
  next: Date | null;
  asked: Asked;
}) {
  const { base, brand } = tab;
  const site = domain ?? `${brand}’s site`;
  const again =
    domain === null ? null : asked.waiting ? (
      <span className="small muted" role="status">
        <Icon name="refresh" size={14} /> Checking {domain} now…
      </span>
    ) : (
      <ActionButton
        action={siteCheckAction}
        fields={{ workspaceId: tab.workspaceId, projectId: tab.projectId }}
        label="Check now"
        className="btn sm"
        icon="refresh"
      />
    );
  const failure =
    asked.failure === null ? null : (
      <Notice tone="warn" icon="warn">
        The last check did not work. {asked.failure}
      </Notice>
    );
  const waiting = asked.waiting ? <RefreshEvery seconds={5} times={60} /> : null;
  if (!check)
    return (
      <>
        {waiting}
        {failure}
        <div className="card">
          <Empty title="Site check runs on the 1st" actions={again}>
            The monthly check reads about 10 key pages on {site}: comparison page, FAQ, schema, facts, AI
            crawler access and freshness.{' '}
            {next
              ? `The next runs on ${formatDate(next)}.`
              : 'It does not run while the client is not tracked.'}
          </Empty>
        </div>
      </>
    );
  const { view } = check;
  return (
    <>
      {waiting}
      {failure}
      <div className="row between mb16">
        <p className="secsub" style={{ margin: 0 }}>
          Monthly check of {formatCount(check.pages)} key {check.pages === 1 ? 'page' : 'pages'} on {site}.
          Last run {formatDate(check.checkedAt)};{' '}
          {next ? `next ${formatDate(next)}` : 'no next one while the client is not tracked'}.
        </p>
        {again}
      </div>
      <div className="grid g2">
        {view.items.map((item) => (
          <div key={item.name} className="card">
            <div className="row between">
              <b>{item.name}</b>
              <MarkPill mark={item.mark} />
            </div>
            {item.found.map((each) => (
              <div key={each.text} className="mt8">
                <p className="small muted">{each.text}</p>
                <OpenFix base={base} fix={each.fix} about={item.name} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="grid g2 mt16">
        <Card title="Structured data" sub="Schema types found in JSON-LD">
          <div className="tblwrap bare">
            <table className="tbl">
              <tbody>
                {view.schema.map((line) => (
                  <tr key={line.type}>
                    <td>
                      <b>{line.type}</b>
                    </td>
                    <td>
                      <MarkPill mark={line.mark} />
                    </td>
                    <td className="small muted">
                      {line.where}
                      {line.fix ? (
                        <div>
                          <OpenFix base={base} fix={line.fix} about={`${line.type} markup`} />
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Page freshness" sub="Last-Modified header or dateModified in schema">
          <div className="tblwrap bare">
            <table className="tbl">
              <tbody>
                {view.freshness.map((line) => (
                  <tr key={line.url}>
                    <td style={{ minWidth: 130 }}>
                      <PageAddress url={line.url} address={line.path} />
                    </td>
                    <td className="small" style={{ whiteSpace: 'nowrap' }}>
                      {line.updated}
                    </td>
                    <td>
                      {line.fix ? (
                        <Link href={fixHref(base, line.fix.id)} className={`pill ${line.mark.pill}`}>
                          {line.mark.text}
                        </Link>
                      ) : (
                        <span className={`pill ${line.mark.pill}`}>{line.mark.text}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted mt12">
            A key page with no update in {STALE_AFTER_MONTHS} months becomes a low-priority fix. A page with
            no date is never flagged as stale.
          </p>
        </Card>
      </div>
      <div className="mt16">
        <Card
          title="AI crawler access"
          sub="What robots.txt allows. The first four decide whether the engines we track can show the site; the other five are shown for information."
        >
          <div className="tblwrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Crawler</th>
                  <th>What it’s for</th>
                  <th>Status</th>
                  <th>
                    <span className="sr">Note</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.crawlers.map((line) => (
                  <tr key={line.token}>
                    <td>
                      <b>{line.token}</b>
                      {line.information ? (
                        <>
                          {' '}
                          <span className="tag">Information</span>
                        </>
                      ) : null}
                    </td>
                    <td>{line.purpose}</td>
                    <td>
                      <MarkPill mark={line.mark} />
                    </td>
                    <td className="small muted">{line.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {view.crawlersFix ? (
            <p className="mt8">
              <OpenFix base={base} fix={view.crawlersFix} about="AI crawler access" />
            </p>
          ) : null}
          <p className="small muted mt12">
            OpenAI says sites that opt out of OAI-SearchBot are not shown in ChatGPT search answers. AI
            Overviews and AI Mode follow Googlebot, not Google-Extended. The table reports what the file
            allows, not what each bot does.
          </p>
        </Card>
      </div>
      {view.unread.length === 0 && view.absent === null ? null : (
        <div className="mt16">
          <Card title="Pages this check could not use" sub="They count neither for nor against the site.">
            {view.unread.map((page) => (
              <p key={page.address} className="small mt8">
                <span className="url">{page.address}</span>{' '}
                <span className="muted">Not checked. {page.why}</span>
              </p>
            ))}
            {view.absent === null ? null : (
              <p className="small muted mt8">
                None of the usual addresses leads to a page we could take for its {view.absent}.
              </p>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
