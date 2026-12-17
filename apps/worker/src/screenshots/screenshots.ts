import {
  DataForSeoError,
  isDataForSeoImage,
  microsFromDollars,
  screenshotImageUrl,
  screenshotObjectKey,
  type DfsTask,
  type FileStore,
} from '@cq/adapters';
import {
  claimScreenshots,
  failScreenshot,
  finishScreenshot,
  retryScreenshot,
  SCREENSHOT_MAX_ATTEMPTS,
  type ClaimedScreenshot,
  type Db,
  type StoredScreenshot,
} from '@cq/db/pipeline';

/**
 * The screenshot job (step 09 section 4.3; F3-12): every five seconds, take the screenshots members
 * asked for on the evidence card, a few at a time. DataForSEO draws each from the SERP task behind
 * the answer, which it holds for 7 days, and returns a link to the image that lasts a day, so the
 * image is copied to our own storage at once. What each call cost is recorded with the request and
 * in the workspace's usage. Nothing is called while a founder has paused submissions or without
 * DataForSEO's login (local development): requests wait.
 */

/** Requests taken by one run. */
export const SCREENSHOT_BATCH = 3;
/** DataForSEO keeps a SERP task, and so can draw its page, for 7 days after it was posted. */
export const SCREENSHOT_WINDOW_MS = 7 * 24 * 3_600_000;
/** A results page is a few megabytes at most; anything larger is not a screenshot. */
export const SCREENSHOT_MAX_BYTES = 20 * 1024 * 1024;
/** What the image link is given to answer. */
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** What the card says when a screenshot could not be taken. */
export const SCREENSHOT_FAILURES = {
  nothing: 'There is no results page to take for this answer.',
  expired: 'DataForSEO keeps a results page for 7 days after the check, and this one’s had passed.',
  unanswered: 'DataForSEO did not answer.',
  noImage: 'DataForSEO sent no image.',
  download: 'The image could not be copied from DataForSEO.',
  store: 'The image could not be stored.',
} as const;

export interface ScreenshotDeps {
  readonly db: Db;
  /** Null without DataForSEO's login: requests wait. */
  readonly dataforseo: { screenshot(providerTaskId: string): Promise<DfsTask> } | null;
  readonly store: Pick<FileStore, 'putFile'>;
  /** Reads the image from DataForSEO's storage. */
  readonly fetch: typeof fetch;
  /** True while a founder has paused submissions (step 04): screenshots wait too. */
  readonly paused: () => Promise<boolean>;
  readonly now: () => Date;
  readonly log: Pick<Console, 'warn'>;
}

export interface ScreenshotRun {
  readonly claimed: number;
  readonly done: number;
  readonly failed: number;
}

type Outcome = 'done' | 'failed' | 'retry';

/** The job: the worker runs it on the fetch queue's schedule, and each test runs it itself. */
export function screenshotsJob(deps: ScreenshotDeps): () => Promise<ScreenshotRun> {
  return async () => {
    if (!deps.dataforseo || (await deps.paused())) return { claimed: 0, done: 0, failed: 0 };
    const claimed = await claimScreenshots(deps.db, deps.now(), SCREENSHOT_BATCH);
    const outcomes = await Promise.all(claimed.map((shot) => take(deps, shot)));
    return {
      claimed: claimed.length,
      done: outcomes.filter((outcome) => outcome === 'done').length,
      failed: outcomes.filter((outcome) => outcome === 'failed').length,
    };
  };
}

async function take(deps: ScreenshotDeps, shot: ClaimedScreenshot): Promise<Outcome> {
  const fail = async (failure: string, call: { costMicros: number; source: string } | null) => {
    await failScreenshot(deps.db, shot.id, failure, call, deps.now());
    return 'failed' as const;
  };
  if (
    !shot.providerTaskId ||
    !shot.postedAt ||
    (shot.engine !== 'ai_overview' && shot.engine !== 'ai_mode')
  ) {
    return fail(SCREENSHOT_FAILURES.nothing, null);
  }
  if (deps.now().getTime() >= shot.postedAt.getTime() + SCREENSHOT_WINDOW_MS) {
    return fail(SCREENSHOT_FAILURES.expired, null);
  }

  let task: DfsTask;
  try {
    task = await deps.dataforseo!.screenshot(shot.providerTaskId);
  } catch (error) {
    // No answer: the call may or may not have been made (and charged), so it is tried once more.
    deps.log.warn(
      `screenshots: ${shot.id} got no answer (${error instanceof Error ? error.message : 'error'})`,
    );
    if (error instanceof DataForSeoError && !error.outcomeUnknown && error.httpStatus !== undefined) {
      return fail(SCREENSHOT_FAILURES.unanswered, null);
    }
    if (shot.attempts < SCREENSHOT_MAX_ATTEMPTS) {
      await retryScreenshot(deps.db, shot.id);
      return 'retry';
    }
    return fail(SCREENSHOT_FAILURES.unanswered, null);
  }

  // Unique per attempt: every call made is metered once (F8-21).
  const call = { costMicros: microsFromDollars(task.cost), source: `screenshot:${shot.id}:${shot.attempts}` };
  if (task.status_code !== 20000) {
    const reason =
      typeof task.status_message === 'string' ? task.status_message.trim().replace(/\.$/, '') : '';
    return fail(
      `DataForSEO could not take it${reason ? `: ${reason.slice(0, 120)}` : ''} (${task.status_code ?? 'no status'}).`,
      call,
    );
  }
  const address = screenshotImageUrl(task);
  if (!address || !isDataForSeoImage(address)) return fail(SCREENSHOT_FAILURES.noImage, call);

  const image = await download(deps, address);
  if (!image) return fail(SCREENSHOT_FAILURES.download, call);
  let stored: StoredScreenshot;
  try {
    const key = screenshotObjectKey(shot.workspaceId, shot.id, image.type);
    await deps.store.putFile(key, image.body, image.type);
    stored = { key, type: image.type, bytes: image.body.byteLength };
  } catch (error) {
    deps.log.warn(`screenshots: ${shot.id} not stored (${error instanceof Error ? error.message : 'error'})`);
    return fail(SCREENSHOT_FAILURES.store, call);
  }
  await finishScreenshot(deps.db, shot.id, stored, call, deps.now());
  return 'done';
}

interface Image {
  readonly body: Uint8Array;
  readonly type: StoredScreenshot['type'];
}

/** The image from DataForSEO's storage, or null when it cannot be read or is not an image. */
async function download(deps: ScreenshotDeps, address: string): Promise<Image | null> {
  try {
    // Redirects are not followed: the address was checked, wherever it might point next was not.
    const response = await deps.fetch(address, {
      redirect: 'error',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > SCREENSHOT_MAX_BYTES) return null;
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength === 0 || body.byteLength > SCREENSHOT_MAX_BYTES) return null;
    const type = imageType(body);
    return type ? { body, type } : null;
  } catch (error) {
    deps.log.warn(`screenshots: image not read (${error instanceof Error ? error.message : 'error'})`);
    return null;
  }
}

/** The image's type from its first bytes, whatever the response claimed: PNG, JPEG or WebP. */
export function imageType(body: Uint8Array): StoredScreenshot['type'] | null {
  const starts = (bytes: readonly number[], at = 0) =>
    bytes.every((byte, index) => body[at + index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}
