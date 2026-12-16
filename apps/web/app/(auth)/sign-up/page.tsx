import type { Metadata } from 'next';
import { safeNextPath } from '../../../lib/auth/paths';
import { googleSignInEnabled } from '../../../lib/auth/settings';
import { PURPOSE, PURPOSE_TITLE } from '../../../lib/legal';
import { first } from '../params';
import { SignUp } from './sign-up';

export const metadata: Metadata = { title: 'Create your account' };

/**
 * Sign-up, the prototype's "Account" step (SP-02, SP-33). The "Workspace" step follows the first
 * sign-in, then the "Plan" step (step 07); the prototype's "First audit" step arrives with step 10.
 */
export default async function SignUpPage(props: PageProps<'/sign-up'>) {
  const params = await props.searchParams;
  return (
    <SignUp
      next={safeNextPath(first(params.next))}
      google={await googleSignInEnabled()}
      purpose={{ title: PURPOSE_TITLE, text: PURPOSE }}
    />
  );
}
