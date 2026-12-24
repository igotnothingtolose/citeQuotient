import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isClientLinkToken } from '../../../../lib/evidence/shared';
import { agencyBranding, agencyName } from '../../../../lib/reports/shared';
import type { ReportEmails } from '../../../../lib/supabase/database';
import { createClient } from '../../../../lib/supabase/server';
import { SharedNotice } from '../../bar';
import { Contact } from '../../stopped';
import { changeReportEmails } from './actions';

export const metadata: Metadata = {
  // Absolute: the app's title template would add our name (F6-15).
  title: { absolute: 'Report emails' },
  referrer: 'no-referrer',
  robots: { index: false, follow: false, nocache: true },
};

async function readEmails(token: string): Promise<ReportEmails | null> {
  if (!isClientLinkToken(token)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('report_emails', { p_token: token });
  if (error) throw new Error(`Could not read a reader’s report emails: ${error.message}`);
  return data;
}

/**
 * Where the link at the foot of a report's email leads (F6-14): the reader stops the emails about one
 * project here, or starts them again, without an account. Opening the page changes nothing, since mail
 * scanners open every link.
 */
export default async function ReportEmailsPage(props: PageProps<'/u/[token]'>) {
  const { token } = await props.params;
  const emails = await readEmails(token);
  if (!emails) notFound();
  const { agency, project } = emails;
  const branding = agencyBranding(agency);

  if (emails.on)
    return (
      <SharedNotice branding={branding} title="Stop these emails?">
        <p>
          {agencyName(agency)} sends you the AI visibility reports on {project}. Once you stop them, no more
          come to your address. Links in the emails you have keep working.
        </p>
        <form action={changeReportEmails.bind(null, token, false)} className="mt16">
          <button type="submit" className="btn pri">
            Stop the emails
          </button>
        </form>
      </SharedNotice>
    );
  if (emails.can_resume)
    return (
      <SharedNotice branding={branding} title="You won’t get these emails any more">
        <p>
          No more reports on {project} come to your address, and {agencyName(agency)} can see that you stopped
          them. You can start them again whenever you like.
        </p>
        <form action={changeReportEmails.bind(null, token, true)} className="mt16">
          <button type="submit" className="btn">
            Send them again
          </button>
        </form>
      </SharedNotice>
    );
  return (
    <SharedNotice branding={branding} title="These emails are off">
      <p>
        No reports on {project} come to your address. To get them again, ask <Contact agency={agency} />.
      </p>
    </SharedNotice>
  );
}
