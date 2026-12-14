import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { missingConsents } from '../../../lib/auth/flows';
import { safeNextPath } from '../../../lib/auth/paths';
import { requireUser } from '../../../lib/auth/session';
import { PURPOSE, PURPOSE_TITLE } from '../../../lib/legal';
import { createClient } from '../../../lib/supabase/server';
import { first } from '../params';
import { Consent } from './consent';

export const metadata: Metadata = { title: 'Before you start' };

/**
 * Asks for agreement to the current terms and privacy policy (SP-33) from anyone who has not given
 * it: people who signed up with Google or through a magic link from the sign-in page, and everyone
 * when a document gets a new version. The sign-up form records it without this page.
 */
export default async function ConsentPage(props: PageProps<'/consent'>) {
  const params = await props.searchParams;
  const next = safeNextPath(first(params.next));
  const user = await requireUser(next === '/' ? '/consent' : `/consent?next=${encodeURIComponent(next)}`);
  if ((await missingConsents(await createClient())).length === 0) redirect(next);
  return <Consent email={user.email} next={next} purpose={{ title: PURPOSE_TITLE, text: PURPOSE }} />;
}
