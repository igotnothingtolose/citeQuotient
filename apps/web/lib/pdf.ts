import type { ReadableFiles } from './storage';

/*
 * A PDF the worker has printed, as a download: audit reports (step 10), client reports (step 13) and our
 * invoices (step 15).
 */

/** "Corvana CRM - November 2026 report.pdf", in a header any browser reads; `plain` for those that can't. */
export function attachment(name: string, plain: string): string {
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

const UNAVAILABLE = 'The PDF can’t be opened right now. Please try again in a few minutes.';

/** The stored PDF as a download, or words for a reader who followed a link to it. */
export async function storedPdf(
  store: ReadableFiles | null,
  key: string,
  disposition: string,
): Promise<Response> {
  const unavailable = (why: string) => {
    console.error('Could not read a stored PDF:', why);
    return new Response(UNAVAILABLE, {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store' },
    });
  };
  if (!store) return unavailable('storage is not configured');
  let file;
  try {
    file = await store.getFile(key);
  } catch (cause) {
    return unavailable(cause instanceof Error ? cause.message : 'error');
  }
  if (!file) return unavailable('not in storage');
  return new Response(new Blob([new Uint8Array(file.body)], { type: 'application/pdf' }), {
    headers: {
      'content-type': 'application/pdf',
      'content-length': String(file.body.byteLength),
      'content-disposition': disposition,
      // The link can stop, so nothing on the way keeps a copy.
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}

/** Leads whoever asked for a PDF there is not, or not yet, to a page that says so. */
export const toPage = (path: string): Response =>
  new Response(null, {
    status: 303,
    headers: { location: path, 'cache-control': 'private, no-store' },
  });
