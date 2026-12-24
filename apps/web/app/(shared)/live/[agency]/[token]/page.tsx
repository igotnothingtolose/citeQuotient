import { accentStyle } from '@cq/audit/branding';
import { liveViewPath } from '@cq/core';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { VIEW_PASS, liveView, readSharedView } from '../../../../../lib/reports/live-view';
import { agencyBranding, agencyName } from '../../../../../lib/reports/shared';
import { createClient } from '../../../../../lib/supabase/server';
import { Empty, PageHead } from '../../../../(app)/shell/parts';
import '../../../../(app)/tracking.css';
import { ReportBar, SharedNotice } from '../../../bar';
import { CountView } from '../../../count-view';
import { Contact, Stopped } from '../../../stopped';
import { unlockView } from './actions';
import { PasscodeForm } from './passcode-form';
import { Fixes, Matrix, Perception, Questions, Tiles, Trend } from './sections';

const readShared = cache(async (token: string) =>
  readSharedView(await createClient(), token, (await cookies()).get(VIEW_PASS)?.value ?? null),
);

export async function generateMetadata(props: PageProps<'/live/[agency]/[token]'>): Promise<Metadata> {
  const { token } = await props.params;
  const shared = await readShared(token);
  return {
    // Absolute: the app's title template would add our name (F6-15).
    title: { absolute: shared?.state === 'open' ? `${shared.name} · AI visibility` : 'AI visibility' },
    // The token is in the address: never send it on.
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * The live client view (step 13 section 4.7; F6-12, F6-15): a project's numbers as they stand after the
 * latest check, view only, under its own unguessable link and in the agency's branding. No sign-in, no
 * way into the app, no other client. The agency chooses the sections and may ask for a passcode; until it
 * is given, the page does not even say whose numbers these are. A link that has stopped says so in the
 * agency's name; anything else is "not found".
 */
export default async function LiveViewPage(props: PageProps<'/live/[agency]/[token]'>) {
  const { agency, token } = await props.params;
  const shared = await readShared(token);
  if (!shared) notFound();
  // The token opens it, and the address says whose it is, so nobody can pass it on under another name.
  const path = liveViewPath(shared.path, token);
  if (shared.path !== agency) redirect(path);
  if (shared.state === 'stopped') return <Stopped agency={shared.agency} what="This dashboard" />;
  const branding = agencyBranding(shared.agency);
  if (shared.state === 'locked')
    return (
      <SharedNotice branding={branding} title="Enter the passcode" narrow>
        <p>{agencyName(shared.agency)} protected this dashboard with a passcode.</p>
        <PasscodeForm unlock={unlockView.bind(null, shared.path, token)} />
      </SharedNotice>
    );

  const view = liveView(shared);
  const client = shared.client?.name ?? shared.name;
  const { label, url } = branding.cta;
  return (
    <>
      <ReportBar branding={branding}>
        <span className="grow" />
        <span className="small muted shared-on">
          {shared.name} · AI visibility · updated after every check
        </span>
        {label && url ? (
          <a className="btn sm cta" href={url} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        ) : null}
      </ReportBar>
      <main className="wrap branded live" style={accentStyle(branding)}>
        <PageHead title={shared.name} sub={view.sub} />
        <div className="stack">
          {view.waiting ? (
            <div className="card">
              <Empty title="The first check hasn’t run yet">
                The numbers show here once it has, and change after every check from then on.
              </Empty>
            </div>
          ) : null}
          {view.tiles ? <Tiles tiles={view.tiles} /> : null}
          {view.trend ? <Trend trend={view.trend} client={client} /> : null}
          {view.questions ? <Questions questions={view.questions} client={client} /> : null}
          {view.perception ? <Perception lines={view.perception} /> : null}
          {view.matrix ? <Matrix rows={view.matrix} client={client} /> : null}
          {view.fixes ? <Fixes fixes={view.fixes} /> : null}
        </div>
        {view.models ? <p className="small muted mt16">{view.models}</p> : null}
        <p className="small muted contact">
          Questions? Contact <Contact agency={shared.agency} />.
        </p>
      </main>
      <CountView path={path} />
    </>
  );
}
