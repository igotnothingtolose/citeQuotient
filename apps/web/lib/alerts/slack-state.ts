import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { isUuid } from '../workspaces/ids';

/*
 * What goes to Slack with somebody who connects it, and comes back with them (step 14; SP-30): a secret of
 * this one attempt, and the workspace and project it is for. The browser keeps a copy, so that only the one
 * that began can finish: without it anybody could send an Admin a link that connects a Slack of theirs.
 */

const COOKIE = 'cq-slack';
/** Slack's code lasts this long too. */
const SECONDS = 10 * 60;
/** Only the way back needs it. */
const PATH = '/slack';

const STATE = /^[\w-]{43}\.([0-9a-f-]{36})(?:\.([0-9a-f-]{36}))?$/;

export interface SlackAttempt {
  readonly workspaceId: string;
  /** Whose settings the person came from. */
  readonly projectId: string | null;
}

/** Begins an attempt, and remembers it in this browser. */
export async function beginAttempt({ workspaceId, projectId }: SlackAttempt): Promise<string> {
  const state = [randomBytes(32).toString('base64url'), workspaceId, ...(projectId ? [projectId] : [])].join(
    '.',
  );
  (await cookies()).set(COOKIE, state, {
    httpOnly: true,
    // Slack's page sends the browser back with a link of its own, which `strict` would leave without it.
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: PATH,
    maxAge: SECONDS,
  });
  return state;
}

/** What an attempt was for; null when the text is none of ours. */
export function readAttempt(state: string | null): SlackAttempt | null {
  const [, workspaceId, projectId] = STATE.exec(state ?? '') ?? [];
  if (!isUuid(workspaceId) || (projectId !== undefined && !isUuid(projectId))) return null;
  return { workspaceId, projectId: projectId ?? null };
}

/** Whether this browser began this attempt. It can end once. */
export async function endAttempt(state: string): Promise<boolean> {
  const store = await cookies();
  if (store.get(COOKIE)?.value !== state) return false;
  store.delete({ name: COOKIE, path: PATH });
  return true;
}
