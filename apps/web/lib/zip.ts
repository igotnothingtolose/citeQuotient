import { attachment } from './pdf';
import type { StreamedFiles } from './storage';

/*
 * A ZIP file the worker has made, as a download: the copy of a workspace's data, and the books of a month
 * (step 15).
 */

export interface StoredZip {
  readonly key: string;
  readonly bytes: number | null;
  /** What it is saved as, and the same for a browser that reads plain letters only. */
  readonly name: string;
  readonly plain: string;
}

/**
 * The file, or words for a reader who followed a link to it. It passes through as our storage sends it,
 * because it may be larger than this server should hold.
 */
export async function storedZip(
  store: StreamedFiles | null,
  { key, bytes, name, plain }: StoredZip,
): Promise<Response> {
  let file;
  try {
    file = (await store?.openFile(key)) ?? null;
  } catch (cause) {
    console.error('Could not open a stored ZIP file:', cause instanceof Error ? cause.message : 'error');
    file = null;
  }
  if (!file)
    return new Response('The file can’t be opened right now. Please try again in a few minutes.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  return new Response(file.body, {
    headers: {
      'content-type': 'application/zip',
      ...(bytes === null ? {} : { 'content-length': String(bytes) }),
      'content-disposition': attachment(name, plain),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
