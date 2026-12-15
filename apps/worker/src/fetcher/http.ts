import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { constants, createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { guardedLookup, isPublicAddress, PrivateAddressError, type AddressPolicy } from './address';

/**
 * One plain HTTP GET as the page fetcher makes it (section 4.10): redirects followed one by one,
 * each address checked, robots.txt asked before every hop, no cookies or credentials ever sent,
 * and the body cut at a size cap. It never throws: a refusal or failure comes back with a reason.
 */

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export interface GetOptions {
  readonly userAgent: string;
  readonly accept: string;
  /** The body is cut here, after decompression. */
  readonly maxBytes: number;
  readonly maxRedirects: number;
  /** Ends everything when the time is up. */
  readonly signal: AbortSignal;
  /** Which addresses may be reached; the public internet only, unless a test says otherwise. */
  readonly allowAddress?: AddressPolicy;
  /** Asked before each request, the first and every redirect: a reason to stop (robots.txt) or null. */
  readonly beforeRequest?: (url: URL) => Promise<string | null>;
  /** Whether to read a response's body: PDFs and videos are labelled, never downloaded. */
  readonly wantBody?: (status: number, contentType: string | null, url: URL) => boolean;
}

export type GetResult =
  | {
      readonly kind: 'response';
      readonly url: URL;
      readonly status: number;
      readonly headers: IncomingHttpHeaders;
      readonly contentType: string | null;
      readonly body: Buffer;
      readonly bodyRead: boolean;
      readonly truncated: boolean;
    }
  | {
      readonly kind: 'stopped';
      readonly url: URL;
      /** unsupported_url, login, private_address, timeout, unreachable, too_many_redirects, ... */
      readonly reason: string;
      /** The last HTTP status seen, for a redirect loop. */
      readonly status?: number;
    };

/** A stop with a reason of its own, raised inside the request. */
class Stop extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

export function headerValue(value: string | readonly string[] | undefined): string | null {
  if (value === undefined) return null;
  return typeof value === 'string' ? value : (value[0] ?? null);
}

/** Why a URL may not be requested at all, or null. */
export function urlRefusal(url: URL, allowAddress: AddressPolicy = isPublicAddress): string | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'unsupported_url';
  // Nothing behind a login is fetched: a URL carrying credentials is not even tried.
  if (url.username !== '' || url.password !== '') return 'login';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0 && !allowAddress(host)) return 'private_address';
  return null;
}

export async function safeGet(start: URL, options: GetOptions): Promise<GetResult> {
  const lookup = guardedLookup(options.allowAddress);
  let url = start;
  for (let hop = 0; ; hop += 1) {
    const refusal = urlRefusal(url, options.allowAddress);
    if (refusal) return { kind: 'stopped', url, reason: refusal };
    const stop = (await options.beforeRequest?.(url)) ?? null;
    if (stop) return { kind: 'stopped', url, reason: stop };

    let response: IncomingMessage;
    try {
      response = await send(url, options, lookup);
    } catch (error) {
      return { kind: 'stopped', url, reason: failure(error, options.signal) };
    }
    const status = response.statusCode ?? 0;
    const location = headerValue(response.headers.location);
    if (REDIRECTS.has(status) && location) {
      response.destroy();
      if (hop >= options.maxRedirects) return { kind: 'stopped', url, reason: 'too_many_redirects', status };
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        return { kind: 'stopped', url, reason: 'http_error', status };
      }
      next.hash = '';
      url = next;
      continue;
    }

    const contentType = headerValue(response.headers['content-type']);
    const base = { kind: 'response', url, status, headers: response.headers, contentType } as const;
    if (!(options.wantBody?.(status, contentType, url) ?? true)) {
      response.destroy();
      return { ...base, body: Buffer.alloc(0), bodyRead: false, truncated: false };
    }
    try {
      const { body, truncated } = await readBody(response, options.maxBytes, options.signal);
      return { ...base, body, bodyRead: true, truncated };
    } catch (error) {
      return { kind: 'stopped', url, reason: failure(error, options.signal) };
    }
  }
}

function send(url: URL, options: GetOptions, lookup: LookupFunction): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'GET',
        headers: {
          'user-agent': options.userAgent,
          accept: options.accept,
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en',
        },
        lookup,
        signal: options.signal,
        // A fresh connection each time: no cookies, no shared state between sites.
        agent: false,
      },
      resolve,
    );
    request.on('error', reject);
    request.end();
  });
}

async function readBody(
  response: IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ body: Buffer; truncated: boolean }> {
  const encoding = (headerValue(response.headers['content-encoding']) ?? '').trim().toLowerCase();
  let stream: Readable = response;
  if (encoding === 'gzip' || encoding === 'x-gzip') {
    stream = response.pipe(createGunzip({ finishFlush: constants.Z_SYNC_FLUSH }));
  } else if (encoding === 'deflate') {
    stream = response.pipe(createInflate({ finishFlush: constants.Z_SYNC_FLUSH }));
  } else if (encoding === 'br') {
    stream = response.pipe(createBrotliDecompress({ finishFlush: constants.BROTLI_OPERATION_FLUSH }));
  } else if (encoding !== '' && encoding !== 'identity') {
    response.destroy();
    throw new Stop('unsupported_encoding');
  }
  if (stream !== response) response.on('error', (error) => stream.destroy(error));
  const onAbort = (): void => {
    stream.destroy(new Stop('timeout'));
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  try {
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      if (size + buffer.length > maxBytes) {
        chunks.push(buffer.subarray(0, maxBytes - size));
        size = maxBytes;
        truncated = true;
        break;
      }
      chunks.push(buffer);
      size += buffer.length;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    response.destroy();
    if (stream !== response) stream.destroy();
  }
  return { body: Buffer.concat(chunks, size), truncated };
}

function failure(error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'timeout';
  if (error instanceof Stop) return error.reason;
  if (error instanceof PrivateAddressError) return 'private_address';
  return 'unreachable';
}
