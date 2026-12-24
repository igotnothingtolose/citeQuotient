import { agencyBranding, agencyName } from '../../lib/reports/shared';
import type { AgencyCard } from '../../lib/supabase/database';
import { SharedNotice } from './bar';

/** Whom to ask, by name and address: a client is never left with a page that leads nowhere (F6-12). */
export const Contact = ({ agency }: { agency: AgencyCard }) =>
  agency.contact ? (
    <>
      {agencyName(agency)} at <a href={`mailto:${agency.contact}`}>{agency.contact}</a>
    </>
  ) : (
    <>{agencyName(agency)}</>
  );

/**
 * A link that worked once: revoked, its project archived, or its agency gone (F6-12). It says so in the
 * agency's name, with the agency's address and never ours.
 */
export const Stopped = ({ agency, what }: { agency: AgencyCard; what: string }) => (
  <SharedNotice branding={agencyBranding(agency)} title="This link no longer works">
    <p>
      {what} is no longer shared here. Ask <Contact agency={agency} /> for a new link.
    </p>
  </SharedNotice>
);
