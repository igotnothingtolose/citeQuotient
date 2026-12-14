import type { Metadata } from 'next';
import { MESSAGES } from '../../../lib/auth/messages';
import { safeNextPath } from '../../../lib/auth/paths';
import { googleSignInEnabled } from '../../../lib/auth/settings';
import { first } from '../params';
import { SignIn, type Notice } from './sign-in';

export const metadata: Metadata = { title: 'Sign in' };

/** Sign-in (SP-02): Google, a magic link, or email and password. */
export default async function SignInPage(props: PageProps<'/sign-in'>) {
  const params = await props.searchParams;
  const next = safeNextPath(first(params.next));
  let notice: Notice | null = null;
  if (first(params.error) === 'callback') notice = { tone: 'bad', text: MESSAGES.callbackFailed };
  else if (first(params['signed-out']) !== undefined) notice = { tone: 'info', text: 'You have signed out.' };
  return <SignIn next={next} google={await googleSignInEnabled()} notice={notice} />;
}
