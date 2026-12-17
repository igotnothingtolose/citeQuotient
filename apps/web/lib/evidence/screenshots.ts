import path from 'node:path';
import { FolderRawStore, R2RawStore, type FileStore } from '@cq/adapters/storage';
import type { ScreenshotOffer } from '../supabase/database';
import type { AppSupabase } from '../supabase/server';
import { refused, type Done, type Failure } from '../workspaces/flows';
import { isUuid } from '../workspaces/ids';
import { WORKSPACE_MESSAGES } from '../workspaces/messages';

/**
 * Screenshots on request (step 09 section 4.3; F3-12). The card renders from our stored copy; a
 * member may also ask for a picture of the Google results page an answer came from, while
 * DataForSEO still holds it. The database decides what may be taken (answer_screenshot and the
 * insert's checks), the worker takes it, and this module files the request and serves our copy.
 */

/** Whether this answer's results page can be taken, and the latest request; null when not the caller's. */
export async function readScreenshotOffer(
  supabase: AppSupabase,
  linkId: string,
): Promise<ScreenshotOffer | null> {
  const { data, error } = await supabase.rpc('answer_screenshot', { p_link_id: linkId });
  if (error) throw new Error(`Could not read the screenshot: ${error.message}`);
  return data;
}

/** Files a request with the person's own session; the database refuses what may not be taken. */
export async function requestScreenshot(
  supabase: AppSupabase,
  workspaceId: string,
  input: { projectId: unknown; linkId: unknown },
): Promise<Done | Failure> {
  if (!isUuid(input.projectId) || !isUuid(input.linkId)) {
    return { ok: false, error: WORKSPACE_MESSAGES.projectNotFound };
  }
  const { error } = await supabase.from('screenshots').insert({
    workspace_id: workspaceId,
    project_id: input.projectId.toLowerCase(),
    link_id: input.linkId.toLowerCase(),
  });
  if (error) {
    // Two requests at once: the second meets the first's row.
    if (error.code === '23505') return { ok: false, error: WORKSPACE_MESSAGES.screenshotRequested };
    return refused(error, 'Requesting a screenshot');
  }
  return { ok: true };
}

/** What the card's screenshot section shows, from answer_screenshot. */
export interface ScreenshotView {
  /** When the offer ends: an hour before DataForSEO's 7 days run out. */
  readonly offerEnds: string;
  /** Still within the window. */
  readonly open: boolean;
  readonly used: number;
  readonly cap: number;
  /** DataForSEO's price for one, as "$0.004". */
  readonly price: string;
  readonly latest: {
    readonly state: 'pending' | 'running' | 'done' | 'failed';
    readonly requestedAt: string;
    readonly finishedAt: string | null;
    readonly failure: string | null;
    /** Where our copy is served, once taken and while this server can read our storage. */
    readonly image: string | null;
  } | null;
}

/** The card's view of an answer's screenshots; null when its engine or answer has nothing to take. */
export function screenshotView(
  offer: ScreenshotOffer | null,
  workspaceId: string,
  projectId: string,
  readable = canReadScreenshots(),
): ScreenshotView | null {
  if (!offer?.offer_ends) return null;
  const latest = offer.latest;
  return {
    offerEnds: offer.offer_ends,
    open: offer.open,
    used: offer.used,
    cap: offer.cap,
    price: priceWords(offer.price_micros, offer.currency),
    latest: latest
      ? {
          state: latest.state,
          requestedAt: latest.requested_at,
          finishedAt: latest.finished_at,
          failure: latest.failure,
          image:
            latest.state === 'done' && readable
              ? screenshotImagePath(workspaceId, projectId, latest.id)
              : null,
        }
      : null,
  };
}

/** Where a taken screenshot is served, inside the workspace's own API. */
export function screenshotImagePath(workspaceId: string, projectId: string, screenshotId: string): string {
  return `/api/workspaces/${workspaceId}/projects/${projectId}/screenshots/${screenshotId}`;
}

/** "$0.004": DataForSEO's price for one, as the card shows it. */
export function priceWords(micros: number, currency: string): string {
  const amount = (micros / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return currency === 'USD' ? `$${amount}` : `${amount} ${currency}`;
}

/** True when this server can read the storage screenshots are kept in (see screenshotStore). */
export function canReadScreenshots(env: NodeJS.ProcessEnv = process.env): boolean {
  return hasR2(env) || env.NODE_ENV === 'development';
}

const hasR2 = (env: NodeJS.ProcessEnv): boolean =>
  Boolean(env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY && env.R2_BUCKET);

/**
 * Where the web app reads screenshots: R2 once deployed, with a key that may only read (SP-32), or
 * in local development the folder the worker writes to without R2. Null when neither is set up.
 */
export function screenshotStore(env: NodeJS.ProcessEnv = process.env): Pick<FileStore, 'getFile'> | null {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  if (R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET) {
    return new R2RawStore({
      accountId: R2_ACCOUNT_ID,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket: R2_BUCKET,
      fetch,
    });
  }
  if (env.NODE_ENV === 'development') return new FolderRawStore(path.resolve(process.cwd(), '../../.data'));
  return null;
}

interface Caller {
  readonly supabase: AppSupabase;
  readonly userId: string | null;
}

const IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);

function refusal(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'private, no-store' } });
}

/**
 * One taken screenshot, for a member of its workspace: row-level security decides who may read
 * the row, and only a row's own key is read from storage.
 */
export async function screenshotImageResponse(
  caller: Caller,
  workspaceId: string,
  projectId: string,
  screenshotId: string,
  store: Pick<FileStore, 'getFile'> | null,
): Promise<Response> {
  if (!caller.userId) return refusal(401, 'not_signed_in');
  if (!isUuid(workspaceId) || !isUuid(projectId) || !isUuid(screenshotId)) return refusal(404, 'not_found');
  const { data, error } = await caller.supabase
    .from('screenshots')
    .select('id, state, image_key, image_type')
    .eq('id', screenshotId.toLowerCase())
    .eq('workspace_id', workspaceId.toLowerCase())
    .eq('project_id', projectId.toLowerCase())
    .maybeSingle();
  if (error) {
    console.error('Could not read a screenshot:', error.code ?? 'no code');
    return refusal(500, 'unavailable');
  }
  if (
    !data ||
    data.state !== 'done' ||
    !data.image_key ||
    !data.image_type ||
    !IMAGE_TYPES.has(data.image_type)
  ) {
    return refusal(404, 'not_found');
  }
  if (!store) return refusal(503, 'storage_not_configured');
  let file;
  try {
    file = await store.getFile(data.image_key);
  } catch (cause) {
    console.error(
      'Could not read a screenshot from storage:',
      cause instanceof Error ? cause.message : 'error',
    );
    return refusal(500, 'unavailable');
  }
  if (!file) return refusal(404, 'not_found');
  return new Response(new Blob([new Uint8Array(file.body)], { type: data.image_type }), {
    headers: {
      // The type the worker recorded from the image's own bytes, never what storage says.
      'content-type': data.image_type,
      'content-length': String(file.body.byteLength),
      'content-disposition': `inline; filename="screenshot-${data.id}${path.extname(data.image_key)}"`,
      // A screenshot never changes once taken; only the person's own browser keeps it.
      'cache-control': 'private, max-age=86400, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
