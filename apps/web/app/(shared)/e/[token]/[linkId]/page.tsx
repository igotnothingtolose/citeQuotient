import { EvidenceBody, evidenceCard } from '@cq/evidence';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { isClientLinkToken } from '../../../../../lib/evidence/shared';
import type { SharedEvidence } from '../../../../../lib/supabase/database';
import { createClient } from '../../../../../lib/supabase/server';
import { isUuid } from '../../../../../lib/workspaces/ids';
import { CaptureTime } from '../../../../(app)/shell/evidence-parts';
import { Icon } from '../../../../(app)/shell/icons';
import { PageHead } from '../../../../(app)/shell/parts';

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
    title: { absolute: shared ? `Evidence · ${shared.agency.name}` : 'Evidence' },
    // The token is in the address: never send it on to the sites the answer cites.
    referrer: 'no-referrer',
    robots: { index: false, follow: false, nocache: true },
  };
}

function Bar({ agency, project }: { agency: string; project?: string }) {
  return (
    <header className="pubbar">
      <b className="agency">{agency}</b>
      <span className="grow" />
      {project ? <span className="small muted">{project} · AI answer evidence</span> : null}
    </header>
  );
}

/**
 * The read-only evidence route (step 09 section 4.4; F3-10): one answer of a project, as its card
 * shows it inside the app (F3-01 to F3-13), opened from a report or the live client view (step 13)
 * without an account, under the link's own unguessable token. Nothing else of the workspace shows:
 * no other run, no way into the app, and only the agency's name, never ours (F6-15). A revoked link,
 * or one whose project is archived, says so in the agency's name; anything else is "not found".
 */
export default async function SharedEvidencePage(props: PageProps<'/e/[token]/[linkId]'>) {
  const { token, linkId } = await props.params;
  const shared = await readShared(token, linkId);
  if (!shared) notFound();
  const agency = shared.agency.name;

  if (shared.state !== 'answer') {
    return (
      <>
        <Bar agency={agency} />
        <main className="wrap">
          <div className="card mt24">
            <div className="card-h">
              <div className="t">
                <h1>
                  {shared.state === 'stopped'
                    ? 'This link no longer works'
                    : 'This answer is not on this link'}
                </h1>
                <p>
                  {shared.state === 'stopped'
                    ? `${agency} has stopped sharing it. Ask them for a new link.`
                    : `Check the address, or ask ${agency} for the link to this answer.`}
                </p>
              </div>
            </div>
          </div>
        </main>
      </>
    );
  }

  const card = evidenceCard(shared.card);
  const { header } = card;
  return (
    <>
      <Bar agency={agency} project={shared.card.project.name} />
      <main className="wrap">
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
        <p className="small muted contact">Questions? Contact {agency}.</p>
      </main>
    </>
  );
}
