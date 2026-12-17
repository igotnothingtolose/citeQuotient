'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef } from 'react';
import type { ScreenshotView } from '../../../../../../../../lib/evidence/screenshots';
import { screenshotAction } from '../../../../../../actions';
import { Icon } from '../../../../../../shell/icons';
import { LocalTime } from '../../../../../../shell/local-time';
import type { FormState } from '../../../../../../states';

const NOTHING_YET: FormState = {};
/** While a screenshot is on its way the card looks again every 5 seconds, for 3 minutes at most. */
const WAIT_MS = 5_000;
const WAITS = 36;

/**
 * A screenshot of the Google results page an answer came from (step 09 section 4.3; F3-12), taken
 * only when a member asks, while DataForSEO still holds the page, and kept in our own storage.
 */
export function ScreenshotSection({
  workspaceId,
  projectId,
  linkId,
  view,
}: {
  workspaceId: string;
  projectId: string;
  linkId: string;
  view: ScreenshotView;
}) {
  const [state, formAction, pending] = useActionState(screenshotAction, NOTHING_YET);
  const router = useRouter();
  const waits = useRef(0);
  const { latest } = view;
  const waiting = latest?.state === 'pending' || latest?.state === 'running';
  useEffect(() => {
    if (!waiting || waits.current >= WAITS) return;
    const timer = setTimeout(() => {
      waits.current += 1;
      router.refresh();
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, view, router]);

  return (
    <section aria-label="Screenshot of the results page">
      <h4 className="ev-h">Screenshot of the results page</h4>
      {latest?.state === 'done' && !latest.image ? (
        <p className="small muted">
          A screenshot was taken {latest.finishedAt ? <LocalTime iso={latest.finishedAt} /> : null}, but it
          cannot be shown here yet: this server has no access to the storage it is kept in.
        </p>
      ) : latest?.state === 'done' && latest.image ? (
        <figure className="shot">
          <a href={latest.image} target="_blank" rel="noopener">
            {/* Our own copy, read with the person's session: never through an image optimiser or cache. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={latest.image}
              alt="Screenshot of the Google results page this answer came from"
              loading="lazy"
            />
          </a>
          <figcaption className="small muted">
            Taken {latest.finishedAt ? <LocalTime iso={latest.finishedAt} /> : null} from DataForSEO’s copy of
            this check. Select it to open it full size.
          </figcaption>
        </figure>
      ) : waiting && latest ? (
        <p className="small muted" role="status">
          Screenshot requested <LocalTime iso={latest.requestedAt} />. It usually takes under a minute, and
          appears here when it is ready.
        </p>
      ) : (
        <>
          {latest?.state === 'failed' ? (
            <p className="small mb12" role="status">
              The last screenshot could not be taken. {latest.failure}
            </p>
          ) : null}
          {!view.open ? (
            <p className="small muted">
              DataForSEO kept this results page until <LocalTime iso={view.offerEnds} />, so a screenshot can
              no longer be taken. The answer above is our own stored copy.
            </p>
          ) : view.used >= view.cap ? (
            <p className="small muted">
              This workspace has taken its {view.cap} screenshots this month. A screenshot can be asked for
              until <LocalTime iso={view.offerEnds} />.
            </p>
          ) : (
            <form action={formAction} className="row">
              <input type="hidden" name="workspaceId" value={workspaceId} />
              <input type="hidden" name="projectId" value={projectId} />
              <input type="hidden" name="linkId" value={linkId} />
              <button type="submit" className="btn" disabled={pending}>
                <Icon name="camera" size={16} />
                {latest?.state === 'failed' ? 'Ask again' : 'Request screenshot'}
              </button>
              <span className="small muted">
                A picture of Google’s results page from DataForSEO’s copy, at {view.price} each. It can be
                asked for until <LocalTime iso={view.offerEnds} />; {view.used} of {view.cap} taken this
                month.
              </span>
            </form>
          )}
        </>
      )}
      {state.error ? (
        <div className="banner bad mt12" role="alert">
          <div className="t">{state.error}</div>
        </div>
      ) : null}
    </section>
  );
}
