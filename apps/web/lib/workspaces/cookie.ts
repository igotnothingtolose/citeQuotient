import { cookies } from 'next/headers';
import { isUuid } from './ids';

/**
 * The workspace a person last chose, so the home page opens it again. Only a hint: every page
 * checks membership in the database, and an id from this cookie that is no longer one of theirs is
 * ignored. Set when someone switches, creates a workspace or accepts an invite.
 */
const WORKSPACE_COOKIE = 'cq-ws';

export async function rememberWorkspace(workspaceId: string): Promise<void> {
  if (!isUuid(workspaceId)) return;
  (await cookies()).set(WORKSPACE_COOKIE, workspaceId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 400 * 24 * 60 * 60,
  });
}

export async function rememberedWorkspace(): Promise<string | null> {
  const value = (await cookies()).get(WORKSPACE_COOKIE)?.value;
  return value && isUuid(value) ? value : null;
}
