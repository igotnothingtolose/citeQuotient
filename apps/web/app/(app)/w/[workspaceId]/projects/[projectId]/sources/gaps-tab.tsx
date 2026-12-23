import { GAPS_SHOWN, formatCount } from '@cq/core';
import Link from 'next/link';
import { fixHref, sourcesHref } from '../../../../../../../lib/sources/address';
import type { GapCard, GapsView, ResolvedGap } from '../../../../../../../lib/sources/gaps';
import { answersHref } from '../../../../../../../lib/tracking/filters';
import { Icon } from '../../../../../shell/icons';
import { Empty, Notice } from '../../../../../shell/parts';
import { RefreshEvery } from '../../../../../shell/refresh-every';
import { PageButtons } from './page-buttons';

export interface TabOf {
  readonly base: string;
  readonly workspaceId: string;
  readonly projectId: string;
  /** The client's name as a sentence uses it. */
  readonly brand: string;
}

/** An address of somebody else's site, opened apart from the app. */
export function PageAddress({ url, address }: { url: string; address: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="url muted">
      {address}
    </a>
  );
}

function Gap({ tab, card }: { tab: TabOf; card: GapCard }) {
  const { base, brand } = tab;
  const about = `“${card.title}”`;
  return (
    <article className="card" aria-label={card.title}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div className="row" style={{ gap: 8 }}>
            <b style={{ fontSize: 15 }}>{card.title}</b>
            <span className="tag">{card.kind}</span>
            {card.state === 'gap' ? null : <span className="tag warn">{card.names}</span>}
          </div>
          <div className="mt8">
            <PageAddress url={card.url} address={card.address} />
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {card.fix ? (
            <Link href={fixHref(base, card.fix.id)} className="pill p-line">
              <Icon name="checksq" size={13} />
              {card.fix.label}
            </Link>
          ) : null}
          {card.creates ? (
            <PageButtons
              workspaceId={tab.workspaceId}
              projectId={tab.projectId}
              pageId={card.id}
              buttons={[
                {
                  intent: 'fix',
                  label: 'Create fix',
                  icon: 'plus',
                  // Nobody has read the page: somebody looks at it by hand first (F5-14).
                  disabled: card.state === 'not_checked',
                  about,
                },
              ]}
            />
          ) : null}
        </div>
      </div>
      <div className="grid g3 mt12 small">
        <div>
          <span className="muted">Cited in</span>
          <br />
          <Link href={answersHref(base, { source: card.id })} className="strong">
            {card.citedIn}
          </Link>
        </div>
        <div>
          <span className="muted">Rivals named</span>
          <br />
          {card.rivals === null ? 'Not checked' : <b>{card.rivals}</b>}
        </div>
        <div>
          <span className="muted">Names {brand}?</span>
          <br />
          <b>{card.names}</b> · {card.state === 'not_checked' ? 'tried' : 'checked'} {card.checked}
        </div>
      </div>
      {card.proof === null ? null : (
        <div className="callout mt12 small">
          <span className="muted">Proof:</span> “{card.proof}”
        </div>
      )}
      {card.why === null ? null : (
        <div className="callout mt12 small">
          <span className="muted">Why:</span> {card.why}
        </div>
      )}
      {card.notes.map((note) => (
        <p key={note} className="small muted mt8">
          {note}
        </p>
      ))}
      <div className="row between mt12">
        <p className="small" style={{ flex: '1 1 260px' }}>
          <span className="muted">Suggested:</span> {card.suggested}
        </p>
        <PageButtons
          workspaceId={tab.workspaceId}
          projectId={tab.projectId}
          pageId={card.id}
          buttons={[
            { intent: 'names_us', label: `It names ${brand}`, ghost: true, about },
            {
              intent: 'check',
              label: card.asked.waiting ? 'Checking again…' : 'Check again',
              icon: 'refresh',
              ghost: true,
              disabled: card.asked.waiting,
              about,
            },
          ]}
        />
      </div>
      {card.asked.failure === null ? null : (
        <p className="small muted mt8">
          <Icon name="warn" size={14} /> Checked again without an answer: {card.asked.failure}
        </p>
      )}
    </article>
  );
}

function Resolved({ tab, gap }: { tab: TabOf; gap: ResolvedGap }) {
  return (
    <div className="banner acc">
      <Icon name="check" size={18} />
      <div className="t">
        <b>{gap.title}</b> · {gap.site}
        <br />
        <span className="small">{gap.when}</span>
      </div>
      {gap.fix ? (
        <Link href={fixHref(tab.base, gap.fix.id)} className="pill p-line">
          <Icon name="checksq" size={13} />
          {gap.fix.label}
        </Link>
      ) : null}
      {gap.marked ? (
        <PageButtons
          workspaceId={tab.workspaceId}
          projectId={tab.projectId}
          pageId={gap.id}
          buttons={[{ intent: 'undo', label: 'Undo', ghost: true, about: `“${gap.title}”` }]}
        />
      ) : null}
    </div>
  );
}

/** How many of the resolved are listed: the newest, enough to see what the last months changed. */
const RESOLVED_SHOWN = 20;

/** "Pages that list rivals, not you" (F5-04 to F5-06, F5-13). */
export function GapsTab({
  tab,
  view,
  archive,
  toCome,
}: {
  tab: TabOf;
  view: GapsView;
  /** The archive instead of the strongest gaps. */
  archive: boolean;
  /** Pages of Missing sites nobody has read yet. */
  toCome: number;
}) {
  const { base, brand } = tab;
  const cards = archive ? view.archived : view.shown;
  const waiting = cards.some((card) => card.asked.waiting);
  const { coverage } = view;
  return (
    <>
      <p className="secsub">
        Third-party pages cited in {brand}’s answers that name rivals but not {brand}, ranked by how often
        they’re cited and whether rivals win the questions that cite them. Each claim shows its proof and the
        date checked.
      </p>
      <div className="statgrid mb16">
        <div className="stat">
          <div className="k">Coverage of cited pages</div>
          <div className="v">{coverage.value}</div>
          <div className="d">{coverage.basis}</div>
        </div>
        <div className="stat">
          <div className="k">Pages that name rivals, not {brand}</div>
          <div className="v">{formatCount(view.gaps)}</div>
          <div className="d">
            {view.gaps > GAPS_SHOWN
              ? `The strongest ${GAPS_SHOWN} are listed; the rest are archived`
              : 'All listed below'}
          </div>
        </div>
        <div className="stat">
          <div className="k">Without an answer</div>
          <div className="v">{formatCount(coverage.notChecked + coverage.notSure)}</div>
          <div className="d">
            {formatCount(coverage.notChecked)} could not be read, {formatCount(coverage.notSure)} not sure;
            neither counts in coverage
          </div>
        </div>
      </div>
      {toCome > 0 ? (
        <Notice tone="info" icon="clock">
          {formatCount(toCome)} more {toCome === 1 ? 'page' : 'pages'} on sites that never name {brand}{' '}
          {toCome === 1 ? 'is' : 'are'} still to be read, the most cited first.
        </Notice>
      ) : null}
      {waiting ? <RefreshEvery seconds={5} times={60} /> : null}
      {archive ? (
        <p className="small mb12">
          <Link href={sourcesHref(base)}>
            <Icon name="arrowl" size={14} /> The strongest {GAPS_SHOWN}
          </Link>
        </p>
      ) : null}
      {cards.length === 0 ? (
        <div className="card">
          <Empty title={archive ? 'Nothing is archived' : 'No gaps found'}>
            {archive
              ? `Every page found is in the list: there are not more than ${GAPS_SHOWN}.`
              : toCome > 0
                ? 'The pages answers cite are still being read.'
                : `No page read so far names a rival without naming ${brand}.`}
          </Empty>
        </div>
      ) : (
        <div className="stack">
          {cards.map((card) => (
            <Gap key={card.id} tab={tab} card={card} />
          ))}
        </div>
      )}
      {!archive && view.archived.length > 0 ? (
        <p className="small mt12">
          <Link href={sourcesHref(base, { archive: true })}>
            {formatCount(view.archived.length)} more in the archive
          </Link>
          <span className="muted">: weaker gaps, kept out of the way until they rise.</span>
        </p>
      ) : null}
      {!archive && view.resolved.length > 0 ? (
        <>
          <h3 className="mt24 mb8" style={{ fontSize: 15 }}>
            Resolved
          </h3>
          {view.resolved.slice(0, RESOLVED_SHOWN).map((gap) => (
            <Resolved key={gap.id} tab={tab} gap={gap} />
          ))}
        </>
      ) : null}
      <p className="small muted mt12">
        Our fetcher uses a clear user agent, respects robots.txt and never logs in. Pages that block it are
        fetched once more with JavaScript; if still blocked, they’re marked “not checked” rather than guessed.
        Pages are re-checked every 30 days.
      </p>
    </>
  );
}
