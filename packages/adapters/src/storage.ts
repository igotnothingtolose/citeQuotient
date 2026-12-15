import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Engine } from '@cq/core';

/**
 * Where raw provider responses are kept (SP-12, step 04 section 4.4): written before the answer
 * row exists, so every answer can be re-parsed from its source. Deployed services write to the
 * Cloudflare R2 bucket; local development and tests write to a folder or to memory. Raw answers
 * never leave our own storage (SP-33).
 */
export interface RawStore {
  /** Writes the body at `key`; writing the same key again replaces it. */
  put(key: string, body: string): Promise<void>;
  /** The body at `key`, or null when there is none. */
  get(key: string): Promise<string | null>;
  /** Names the store in logs without revealing credentials, such as "r2:cq-staging". */
  readonly label: string;
}

/**
 * `raw/dataforseo/{engine}/{yyyy}/{mm}/{dd}/{task_id}.json`, dated by when the task was posted
 * (UTC), so fetching the same task again writes the same key.
 */
export function rawObjectKey(engine: Engine, providerTaskId: string, postedAt: Date): string {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(providerTaskId)) throw new RangeError('not a DataForSEO task id');
  const day = postedAt.toISOString().slice(0, 10).split('-').join('/');
  return `raw/dataforseo/${engine}/${day}/${providerTaskId}.json`;
}

function checkKey(key: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9/._-]*$/.test(key) || key.includes('..') || key.includes('//')) {
    throw new RangeError('an object key is letters, digits and / . _ - only');
  }
  return key;
}

/** In memory, for tests. */
export class MemoryRawStore implements RawStore {
  readonly label = 'memory';
  readonly objects = new Map<string, string>();

  put(key: string, body: string): Promise<void> {
    return settle(() => {
      this.objects.set(checkKey(key), body);
    });
  }

  get(key: string): Promise<string | null> {
    return settle(() => this.objects.get(checkKey(key)) ?? null);
  }
}

/** Runs `work` and reports its result or error as a promise, as the stores' callers expect. */
function settle<T>(work: () => T): Promise<T> {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

/** A local folder, for development without R2. */
export class FolderRawStore implements RawStore {
  readonly label: string;

  constructor(private readonly root: string) {
    this.label = `folder:${root}`;
  }

  async put(key: string, body: string): Promise<void> {
    const file = path.join(this.root, checkKey(key));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, 'utf8');
  }

  async get(key: string): Promise<string | null> {
    try {
      return await readFile(path.join(this.root, checkKey(key)), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
}

export interface R2Options {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  readonly fetch: typeof fetch;
  readonly now?: () => Date;
}

/** Cloudflare R2 through its S3 API, signed with AWS Signature Version 4 (region "auto"). */
export class R2RawStore implements RawStore {
  readonly label: string;
  private readonly base: string;

  constructor(private readonly options: R2Options) {
    if (!/^[a-f0-9]{32}$/i.test(options.accountId))
      throw new RangeError('R2_ACCOUNT_ID is a 32-character id');
    this.label = `r2:${options.bucket}`;
    this.base = `https://${options.accountId}.r2.cloudflarestorage.com/${options.bucket}/`;
  }

  async put(key: string, body: string): Promise<void> {
    const response = await this.send('PUT', key, body);
    if (!response.ok) throw new Error(`R2 refused to store ${key} (HTTP ${response.status})`);
  }

  async get(key: string): Promise<string | null> {
    const response = await this.send('GET', key, '');
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`R2 refused to read ${key} (HTTP ${response.status})`);
    return response.text();
  }

  private send(method: 'GET' | 'PUT', key: string, body: string): Promise<Response> {
    const url = new URL(this.base + checkKey(key));
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': sha256Hex(body),
      'x-amz-date': amzDate((this.options.now ?? (() => new Date()))()),
    };
    if (method === 'PUT') headers['content-type'] = 'application/json';
    const authorization = signV4({
      method,
      url,
      headers,
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      region: 'auto',
      service: 's3',
    });
    const { host: _host, ...sent } = headers;
    return this.options.fetch(url, {
      method,
      headers: { ...sent, authorization },
      body: method === 'PUT' ? body : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  }
}

const sha256Hex = (data: string): string => createHash('sha256').update(data, 'utf8').digest('hex');
const hmac = (key: string | Buffer, data: string): Buffer =>
  createHmac('sha256', key).update(data, 'utf8').digest();

/** "20130524T000000Z" */
export function amzDate(at: Date): string {
  return at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** RFC 3986 encoding of one path segment, as Signature Version 4 requires. */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export interface SignInput {
  readonly method: string;
  readonly url: URL;
  /** Every header to sign, host and x-amz-date and x-amz-content-sha256 included (lower-case names). */
  readonly headers: Readonly<Record<string, string>>;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region: string;
  readonly service: string;
}

/** The Authorization header for one request (AWS Signature Version 4, header form). */
export function signV4(input: SignInput): string {
  const date = input.headers['x-amz-date'];
  const payloadHash = input.headers['x-amz-content-sha256'];
  if (!date || !payloadHash) throw new Error('x-amz-date and x-amz-content-sha256 must be signed');
  const names = Object.keys(input.headers)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = names.map((name) => `${name}:${(input.headers[name] ?? '').trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalUri = input.url.pathname
    .split('/')
    .map((segment) => encodeSegment(decodeURIComponent(segment)))
    .join('/');
  const canonicalQuery = [...input.url.searchParams.entries()]
    .map(([key, value]) => `${encodeSegment(key)}=${encodeSegment(value)}`)
    .sort()
    .join('&');
  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const day = date.slice(0, 8);
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(canonicalRequest)].join('\n');
  const key = hmac(
    hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), input.service),
    'aws4_request',
  );
  const signature = createHmac('sha256', key).update(stringToSign, 'utf8').digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}
