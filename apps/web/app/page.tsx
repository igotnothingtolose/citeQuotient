import { redirect } from 'next/navigation';
import { requireConsentedUser } from '../lib/auth/session';
import { homePath, listMyWorkspaces } from '../lib/workspaces/access';
import { rememberedWorkspace } from '../lib/workspaces/cookie';

/**
 * The home page opens the workspace the person last chose, or their first one; someone with no
 * workspace yet goes on to sign-up's Workspace step. Signed-out visitors are sent to sign-in by the
 * proxy, and people who have not agreed to the current terms go to the consent page first.
 */
export default async function HomePage() {
  const user = await requireConsentedUser('/');
  redirect(homePath(await listMyWorkspaces(user.id), await rememberedWorkspace()));
}
