import type { Db } from '@cq/db/pipeline';
import type { FetchPageResult } from './fetcher';

/*
 * What `pnpm fetcher:try` shows for each page (step 04 testing instruction 5): the result the
 * fetcher returned and what it stored, so the founders can check robots.txt, the 2 MB cap, the
 * PDF and video labels, the Content Parsing fallback and the 30-day cache on real pages.
 */

export interface StoredPageView {
  readonly final_url: string | null;
  readonly http_status: number | null;
  readonly content_type: string | null;
  readonly title: string | null;
  readonly chars: number;
  readonly json_ld_items: number;
  readonly truncated: boolean;
  readonly bytes: number;
  readonly elapsed_ms: number;
  readonly expires_at: Date;
}

export async function storedPage(db: Db, pageId: string): Promise<StoredPageView | null> {
  const [row] = await db<StoredPageView[]>`
    select final_url, http_status, content_type, title, coalesce(char_length(text), 0)::int as chars,
           jsonb_array_length(json_ld)::int as json_ld_items, truncated, bytes, elapsed_ms, expires_at
    from public.pages where id = ${pageId}`;
  return row ?? null;
}

const METHODS: Readonly<Record<FetchPageResult['method'], string>> = {
  own: 'our own request',
  content_parsing: 'Content Parsing',
  content_parsing_js: 'Content Parsing with JavaScript',
};

const size = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} kB`;

/** The lines shown for one page. */
export function describeTry(url: string, result: FetchPageResult, page: StoredPageView | null): string[] {
  const lines = [url];
  const STATES: Readonly<Record<Exclude<FetchPageResult['status'], 'not_checked'>, string>> = {
    ok: 'read',
    pdf: 'labelled PDF, not parsed',
    video: 'labelled video, not parsed',
  };
  const state =
    result.status === 'not_checked'
      ? `not checked: ${(result.reason ?? 'no reason given').replaceAll('_', ' ')}`
      : STATES[result.status];
  lines.push(
    `  ${state}, by ${METHODS[result.method]}${result.fromCache ? ', from the cache' : ''}; ` +
      `cost $${(result.costMicros / 1_000_000).toFixed(5)}.`,
  );
  if (page) {
    const http = [page.http_status ?? 'no HTTP status', page.content_type ?? 'no content type'].join(' ');
    lines.push(
      `  ${http}; ${size(page.bytes)}${page.truncated ? ', cut at the 2 MB cap' : ''}; ${page.elapsed_ms} ms; ` +
        `kept until ${page.expires_at.toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
    );
    if (result.status === 'ok') {
      lines.push(
        `  Title: ${page.title ? `“${page.title}”` : 'none'}; ${page.chars} characters of text; ` +
          `${page.json_ld_items} JSON-LD items.`,
      );
    }
    if (page.final_url && page.final_url !== url) lines.push(`  Ended at ${page.final_url}.`);
  }
  return lines;
}
