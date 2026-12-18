import { reportDate, type ReportBranding } from '@cq/audit';
import '@cq/audit/report.css';
import { AuditReportView, ReportMark, accentStyle } from '@cq/audit/view';
import { auditLinkPath } from '@cq/core';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache, type ReactNode } from 'react';
import { isReportToken } from '../../../../lib/audits/shared';
import { formatDate } from '../../../../lib/format';
import { canReadFiles } from '../../../../lib/storage';
import type { SharedAudit } from '../../../../lib/supabase/database';
import { createClient } from '../../../../lib/supabase/server';
import { Icon } from '../../../(app)/shell/icons';
import { CountView } from './count-view';

/** The report behind a link; null for a link nobody issued. */
const readShared = cache(async (token: string): Promise<SharedAudit | null> => {
  if (!isReportToken(token)) return null;
  // No session needed: shared_audit checks the token and reads past row-level security.
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('shared_audit', { p_token: token });
  if (error) throw new Error(`Could not read the shared report: ${error.message}`);
  return data;
});

export async function generateMetadata(props: PageProps<'/a/[token]'>): Promise<Metadata> {
  const { token } = await props.params;
  const shared = await readShared(token);
  return {
    // Absolute: the app's title template would add our name to an agency's report (F1-13).
    title: {
      absolute:
        shared?.state === 'live' ? `AI visibility audit · ${shared.report.brand}` : 'AI visibility audit',
    },
    // The token is in the address: never send it on to the pages the report links to.
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

function ReportBar({ branding, children }: { branding: ReportBranding; children?: ReactNode }) {
  return (
    <header className="pubbar report-bar" style={accentStyle(branding)}>
      <b className="mark">
        <ReportMark branding={branding} />
      </b>
      {children}
    </header>
  );
}

/** Why a link that did exist shows no report, in its owner's name. */
function Closed({ shared }: { shared: Exclude<SharedAudit, { state: 'live' }> }) {
  const { branding } = shared;
  const whom = branding.owner === 'agency' ? branding.name : 'the person who sent it to you';
  return (
    <>
      <ReportBar branding={branding} />
      <main className="wrap">
        <div className="card mt24">
          <div className="card-h">
            <div className="t">
              <h1>{shared.state === 'expired' ? 'This link has expired' : 'This link no longer works'}</h1>
              <p>
                {shared.state === 'expired'
                  ? `The report was open until ${formatDate(shared.expired_at)}. Ask ${whom} for a new link.`
                  : `The report is no longer shared. Ask ${whom} about it.`}
              </p>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}

/**
 * The audit as its prospect opens it (F1-13, F1-14; step 10 section 4.5): the frozen report under its
 * own unguessable link, with no sign-in, for 90 days. It carries the branding frozen with it: an
 * agency's, with nothing of ours, or ours on the Free plan. A link that has run out, or whose
 * workspace is closing, says so in the same name; anything else is "not found".
 */
export default async function SharedReportPage(props: PageProps<'/a/[token]'>) {
  const { token } = await props.params;
  const shared = await readShared(token);
  if (!shared) notFound();
  if (shared.state !== 'live') return <Closed shared={shared} />;

  const { report, branding } = shared;
  const { label, url } = branding.cta;
  return (
    <>
      <ReportBar branding={branding}>
        <span className="small muted shared-on">
          · shared {reportDate(shared.published_at, report.market)} · link expires{' '}
          {reportDate(shared.expires_at, report.market)}
        </span>
        <span className="grow" />
        {shared.pdf === 'ready' && canReadFiles() ? (
          <a className="btn sm" href={`${auditLinkPath(token)}/pdf`}>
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
        <AuditReportView report={report} branding={branding} />
      </main>
      <CountView path={auditLinkPath(token)} />
    </>
  );
}
