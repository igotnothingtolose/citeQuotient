'use client';

import { formatCount } from '@cq/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { clock, followAudit } from '../../../../../../lib/audits/follow';
import type { EngineProgress, ProgressView } from '../../../../../../lib/audits/progress';
import { CopyButton } from '../../../../shell/copy-button';
import { Icon } from '../../../../shell/icons';
import { Notice, PageHead } from '../../../../shell/parts';

/** Waits, and then until somebody looks: a page in the background asks nothing. */
async function waitForSomebody(ms: number): Promise<void> {
  await new Promise((resolve) => window.setTimeout(resolve, ms));
  if (document.visibilityState !== 'hidden') return;
  await new Promise<void>((resolve) => {
    const look = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', look);
      resolve();
    };
    document.addEventListener('visibilitychange', look);
  });
}

const STAGE_CLASS = { done: 'done', running: 'run', waiting: 'wait', not_needed: 'wait' } as const;

/** "57 of 60 · 3 no AI Overview": what came back from an engine, and what did not (SP-35). */
function engineNote({ answered, requested, live, noOverview, missing }: EngineProgress): string {
  return [
    `${formatCount(answered)} of ${formatCount(requested)}`,
    live > 0 ? `${formatCount(live)} asked again live` : '',
    noOverview > 0 ? `${formatCount(noOverview)} without an AI Overview` : '',
    missing > 0 ? `${formatCount(missing)} missing` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The audit while it runs (F1-08, F1-19), as the prototype shows it: the clock, the stages with when
 * each ended, every engine's answers so far, and the report once it is out.
 */
export function RunningAudit({
  brand,
  details,
  progressHref,
  listHref,
  origin,
  start,
  cost,
}: {
  brand: string;
  details: string;
  progressHref: string;
  listHref: string;
  /** This app's address, for the report's link. */
  origin: string;
  start: ProgressView;
  /** List prices: of one answer, of this audit's data, and of a 20-question audit's (F1-18). */
  cost: { readonly answer: string; readonly audit: string; readonly usual: string };
}) {
  const router = useRouter();
  const [view, setView] = useState(start);
  const [touch, setTouch] = useState<'ok' | 'lost' | 'gone'>('ok');
  /** Seconds since `view` was read, so the clock moves between two looks. */
  const [since, setSince] = useState(0);
  const published = view.state === 'published';

  useEffect(() => {
    let live = true;
    void followAudit(
      {
        read: async () => {
          const response = await fetch(progressHref, { cache: 'no-store' });
          if (response.status === 401 || response.status === 404) return null;
          if (!response.ok) throw new Error(`progress answered ${response.status}`);
          return (await response.json()) as ProgressView;
        },
        wait: waitForSomebody,
        live: () => live,
      },
      (seen) => {
        if (seen.kind !== 'progress') {
          setTouch(seen.kind);
          return;
        }
        setTouch('ok');
        setView(seen.view);
        setSince(0);
        // Anything but a run or its report is another page: the server shows it.
        if (seen.view.state === 'failed' || seen.view.state === 'review') router.refresh();
      },
    );
    const timer = window.setInterval(() => setSince((seconds) => seconds + 1), 1_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [progressHref, router]);

  const seconds = (view.seconds ?? 0) + (published ? 0 : since);
  return (
    <>
      <PageHead title={`${published ? 'Audit ready:' : 'Auditing'} ${brand}`} sub={details} />
      {published ? (
        <Notice
          tone="acc"
          icon="check"
          action={
            <div className="row">
              {view.link ? (
                <CopyButton text={`${origin}${view.link}`} label="Copy link" className="btn sm" />
              ) : null}
              <button type="button" className="btn sm pri" onClick={() => router.refresh()}>
                Open report
              </button>
            </div>
          }
        >
          <b>
            Ready in {view.took} · {formatCount(view.answered)} of {formatCount(view.requested)} answers
            returned.
          </b>{' '}
          The web report is live at an unguessable link that needs no login, and the PDF is printed from the
          same page.
        </Notice>
      ) : touch === 'gone' ? (
        <Notice tone="warn" icon="warn">
          <b>This page has stopped updating.</b> You may have been signed out in another tab.{' '}
          <button type="button" className="linkbtn" onClick={() => router.refresh()}>
            Reload it
          </button>
        </Notice>
      ) : touch === 'lost' ? (
        <Notice tone="warn" icon="warn">
          <b>We can’t reach CiteQuotient just now.</b> The audit goes on; this page keeps trying.
        </Notice>
      ) : (
        <div className="banner">
          <Icon name="info" />
          <div className="t">
            You can leave this page. The audit goes on, and the report will be in your{' '}
            <Link href={listHref}>list of audits</Link>.
          </div>
        </div>
      )}
      <div className="grid g21">
        <section className="card" aria-label="Progress">
          <div className="row between mb12">
            <b>Progress</b>
            <span className="num strong" style={{ fontSize: 20 }} role="timer">
              {clock(seconds)}
            </span>
          </div>
          <ol className="prog">
            {view.stages.map((stage) => (
              <li key={stage.key} className={`pstep ${STAGE_CLASS[stage.state]}`}>
                <span className="ic">{stage.state === 'done' ? <Icon name="check" size={13} /> : null}</span>
                <span>
                  <b>{stage.name}</b>
                  <small>{stage.detail}</small>
                </span>
                <span className="tm">
                  {stage.state === 'done' && stage.at !== null ? clock(stage.at) : null}
                  {stage.state === 'running' ? 'running' : null}
                  {stage.state === 'not_needed' ? 'not needed' : null}
                </span>
              </li>
            ))}
          </ol>
        </section>
        <div className="stack">
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Answers by engine</h3>
                <p>
                  {view.requested > 0
                    ? `${formatCount(view.answered)} of ${formatCount(view.requested)}${published ? '' : ' so far'}`
                    : 'Asked once the questions are drafted'}
                </p>
              </div>
            </div>
            {view.engines.map((engine) => (
              <div className="mb12" key={engine.engine}>
                <div className="row between small">
                  <b>{engine.label}</b>
                  <span className="num">
                    {engine.requested > 0 ? engineNote(engine) : <span className="muted">waiting</span>}
                  </span>
                </div>
                <div className="meter mt8" aria-hidden="true">
                  <i
                    style={{
                      width: `${engine.requested > 0 ? (engine.answered / engine.requested) * 100 : 0}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </section>
          <section className="card">
            <div className="card-h">
              <div className="t">
                <h3>Data cost</h3>
              </div>
            </div>
            <p className="num" style={{ font: '600 26px var(--fd)' }}>
              About {cost.audit}
            </p>
            <p className="small muted">
              Priority queue at {cost.answer} an answer, plus parsing, page checks and drafting. About{' '}
              {cost.usual} for a 20-question audit.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
