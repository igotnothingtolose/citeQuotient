import { accentStyle } from '@cq/audit/branding';
import { EvidenceBody, evidenceCard } from '@cq/evidence';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { isClientLinkToken } from '../../../../../lib/evidence/shared';
import { agencyBranding, agencyName } from '../../../../../lib/reports/shared';
import type { SharedEvidence } from '../../../../../lib/supabase/database';
import { createClient } from '../../../../../lib/supabase/server';
import { isUuid } from '../../../../../lib/workspaces/ids';
import { CaptureTime } from '../../../../(app)/shell/evidence-parts';
import { Icon } from '../../../../(app)/shell/icons';
import { PageHead } from '../../../../(app)/shell/parts';
import { ReportBar, SharedNotice } from '../../../bar';
import { Contact, Stopped } from '../../../stopped';

/** One answer under a client link; null for a link nobody issued or a malformed address. */
const readShared = cache(async (token: string, linkId: string): Promise<SharedEvidence | null> => {
  if (!isClientLinkToken(token) || !isUuid(linkId)) return null;
  // No session needed: shared_evidence checks the token and reads past row-level security.
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('shared_evidence', {
    p_token: token,
    p_link_id: linkId.toLowerCase(),
  });
  if (error) throw new Error(`Could not read the shared answer: ${error.message}`);
  return data;
});

export async function generateMetadata(props: PageProps<'/e/[token]/[linkId]'>): Promise<Metadata> {
  const { token, linkId } = await props.params;
  const shared = await readShared(token, linkId);
  return {
    // Absolute: the app's title template would add our name (F6-15).
    title: { absolute: shared ? `Evidence · ${agencyName(shared.agency)}` : 'Evidence' },
    // The token is in the address: never send it on to the sites the answer cites.
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

/**
 * The read-only evidence route (step 09 section 4.4; F3-10): one answer of a project, as its card
 * shows it inside the app (F3-01 to F3-13), opened from a client report that cites it, without an
 * account, under that report's own unguessable token. It wears the report's branding, and nothing else
 * of the workspace shows: no other run, no answer the report does not cite, no way into the app, and
 * only the agency's name, never ours (F6-15). A link that has stopped says so in the agency's name;
 * anything else is "not found".
 */
export default async function SharedEvidencePage(props: PageProps<'/e/[token]/[linkId]'>) {
  const { token, linkId } = await props.params;
  const shared = await readShared(token, linkId);
  if (!shared) notFound();
  const { agency } = shared;
  if (shared.state === 'stopped') return <Stopped agency={agency} what="This answer" />;
  if (shared.state === 'missing')
    return (
      <SharedNotice branding={agencyBranding(agency)} title="This answer is not on this link">
        <p>
          Check the address, or ask <Contact agency={agency} /> for the link to this answer.
        </p>
      </SharedNotice>
    );

  const { branding } = shared;
  const card = evidenceCard(shared.card);
  const { header } = card;
  return (
    <>
      <ReportBar branding={branding}>
        <span className="grow" />
        <span className="small muted">{shared.card.project.name} · AI answer evidence</span>
      </ReportBar>
      <main className="wrap branded" style={accentStyle(branding)}>
        <PageHead
          eyebrow={header.branded ? 'Branded prompt · Evidence' : 'Evidence'}
          title={<span lang={card.lang}>“{header.prompt}”</span>}
          sub={
            <>
              {header.engine} · {header.run} ·{' '}
              {header.capturedAt ? <CaptureTime iso={header.capturedAt} /> : 'Capture time not given'} ·{' '}
              {header.model} · {header.country} · {header.language}
            </>
          }
        />
        <div className="card">
          <EvidenceBody
            card={card}
            flagIcon={(tone) => (
              <Icon name={tone === 'warn' ? 'warn' : tone === 'ok' ? 'check' : 'info'} size={17} />
            )}
          />
        </div>
        <p className="small muted mt16">
          The answer as the engine gave it when it was checked, from the stored copy; nothing is fetched live.
        </p>
        <p className="small muted contact">
          Questions? Contact <Contact agency={agency} />.
        </p>
      </main>
    </>
  );
}
