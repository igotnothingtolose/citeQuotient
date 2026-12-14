import type { Metadata } from 'next';
import Link from 'next/link';
import { getSessionUser, requireConsentedUser } from '../../../../lib/auth/session';
import { isInviteToken } from '../../../../lib/workspaces/flows';
import { listMyWorkspaces } from '../../../../lib/workspaces/access';
import { AcceptInvite } from './accept-invite';

// The link's token is a secret: no page this one links to may receive it in a Referer header.
export const metadata: Metadata = { title: 'Your invite', referrer: 'no-referrer' };

/**
 * An invite link (SP-06). Anyone may open it; accepting needs an account with the invited address,
 * agreement to the current terms (SP-33), and a token that is unused and under seven days old. The
 * database checks all of it when the person accepts.
 */
export default async function InvitePage(props: PageProps<'/invite/[token]'>) {
  const { token } = await props.params;
  const path = `/invite/${token}`;

  if (!isInviteToken(token)) {
    const user = await getSessionUser();
    const [workspace] = user ? await listMyWorkspaces(user.id) : [];
    return (
      <>
        <div>
          <h1 className="auth-title">This invite link is not valid</h1>
          <p className="muted mt8">
            Check that the whole link from the email was opened, or ask the person who invited you to send a
            new one.
          </p>
        </div>
        <p className="small">
          {workspace ? (
            <Link href={`/w/${workspace.id}`}>Go to {workspace.name}</Link>
          ) : (
            <Link href="/">Go to the app</Link>
          )}
        </p>
      </>
    );
  }

  if (!(await getSessionUser())) {
    const next = encodeURIComponent(path);
    return (
      <>
        <div>
          <h1 className="auth-title">You’re invited</h1>
          <p className="muted mt8">
            Someone invited you to their workspace. Sign in, or create an account, with the email address the
            invite was sent to; you come straight back here to accept it.
          </p>
        </div>
        <div className="stack">
          <Link href={`/sign-up?next=${next}`} className="btn pri">
            Create an account
          </Link>
          <Link href={`/sign-in?next=${next}`} className="btn">
            Sign in
          </Link>
        </div>
        <p className="small muted">Invite links work once, for 7 days.</p>
      </>
    );
  }

  const user = await requireConsentedUser(path);
  return (
    <>
      <div>
        <h1 className="auth-title">Accept your invite</h1>
        <p className="muted mt8">
          You are signed in as <b>{user.email}</b>. The invite must have been sent to this address.
        </p>
      </div>
      <AcceptInvite token={token} />
      <p className="small muted">
        Signed in with another address? Sign out from the app’s account menu, then open the invite link again.
      </p>
    </>
  );
}
