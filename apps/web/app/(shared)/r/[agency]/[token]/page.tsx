import '@cq/audit/report.css';
import { reportLinkPath } from '@cq/core';
import '@cq/reports/report.css';
import { ClientReportView } from '@cq/reports/view';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { cache } from 'react';
import { sharedEvidencePath } from '../../../../../lib/evidence/shared';
import { readSharedReport, sentOn } from '../../../../../lib/reports/shared';
import { canReadFiles } from '../../../../../lib/storage';
import { createClient } from '../../../../../lib/supabase/server';
import { Icon } from '../../../../(app)/shell/icons';
import { ReportBar } from '../../../bar';
import { CountView } from '../../../count-view';
import { Stopped } from '../../../stopped';

const readShared = cache(async (token: string) => readSharedReport(await createClient(), token));

export async function generateMetadata(props: PageProps<'/r/[agency]/[token]'>): Promise<Metadata> {
  const { token } = await props.params;
  const shared = await readShared(token);
  return {
    // Absolute: the app's title template would add our name, here and in the PDF's own title (F6-15).
    title: {
      absolute:
        shared?.state === 'live'
          ? `${shared.report.title} · ${shared.report.client}`
          : 'AI visibility report',
    },
    // The token is in the address: never send it on to the pages the report links to.
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * A client report as its reader opens it (F6-04, F6-10): the frozen report under its own unguessable
 * link, with no sign-in, in the branding frozen with it. The PDF service prints a monthly one from this
 * page. The workspace's own people may look a draft over here before it goes out; to anyone else a draft
 * does not exist. A link that has stopped says so in the agency's name; anything else is "not found".
 */
export default async function ClientReportPage(props: PageProps<'/r/[agency]/[token]'>) {
  const { agency, token } = await props.params;
  const shared = await readShared(token);
  if (!shared) notFound();
  // The token opens it, and the address says whose it is, so nobody can pass it on under another name.
  if (shared.path !== agency) redirect(reportLinkPath(shared.path, token));
  if (shared.state === 'stopped') return <Stopped agency={shared.agency} what="This report" />;

  const { report, branding, comments, draft } = shared;
  const { label, url } = branding.cta;
  const path = reportLinkPath(shared.path, token);
  return (
    <>
      <ReportBar branding={branding}>
        <span className="small muted shared-on">
          · {report.client} · {report.title}
        </span>
        {draft ? <span className="tag warn">Draft: only your workspace can open it</span> : null}
        <span className="grow" />
        {shared.pdf === 'ready' && canReadFiles() ? (
          <a className="btn sm" href={`${path}/pdf`}>
            <Icon name="download" size={15} /> Download PDF
          </a>
        ) : null}
        {label && url ? (
          <a className="btn sm cta" href={url} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        ) : null}
      </ReportBar>
      <main className="wrap report">
        <ClientReportView
          report={report}
          branding={branding}
          comments={comments}
          sentOn={sentOn(shared, report.market)}
          answerHref={(link) => sharedEvidencePath(token, link)}
        />
      </main>
      {draft ? null : <CountView path={path} />}
    </>
  );
}
