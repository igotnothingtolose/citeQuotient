import { createHash, createHmac } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** A file kept with its media type, such as a screenshot. */
export interface StoredFile {
  readonly body: Uint8Array;
  readonly contentType: string;
}

/** A file to pass on as it arrives, for one too large to hold in memory. */
export interface OpenedFile {
  readonly body: ReadableStream<Uint8Array>;
  readonly contentType: string;
}

/**
 * Files the product keeps in the same bucket as raw answers: screenshots taken on request (step
 * 09), audit reports, client reports and our invoices as PDFs (steps 10, 13 and 15), and the copies of
 * their data that customers ask for (step 15).
 */
export interface FileStore {
  /**
   * Writes `body` at `key` with its media type; writing the same key again replaces it. A `Blob` of a file
   * on disk is read as it is sent.
   */
  putFile(key: string, body: Uint8Array | Blob, contentType: string): Promise<void>;
  /** The file at `key`, or null when there is none. */
  getFile(key: string): Promise<StoredFile | null>;
  /** The same, as it arrives. */
  openFile(key: string): Promise<OpenedFile | null>;
  /** Removes what is at `key`, a raw answer or a file; one that is already gone is no error. */
  deleteFile(key: string): Promise<void>;
  readonly label: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const IMAGE_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** Media types by file name extension, for a folder, which keeps no type of its own. */
const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ...IMAGE_TYPE_BY_EXTENSION,
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

const typeByName = (key: string): string =>
  TYPE_BY_EXTENSION[path.extname(key).toLowerCase()] ?? 'application/octet-stream';

/**
 * `screenshots/{workspace}/{screenshot}.{png|jpg|webp}`: one file per request, under the workspace
 * it belongs to.
 */
export function screenshotObjectKey(workspaceId: string, screenshotId: string, contentType: string): string {
  if (!UUID.test(workspaceId) || !UUID.test(screenshotId))
    throw new RangeError('not a workspace or screenshot id');
  const extension = Object.entries(IMAGE_TYPE_BY_EXTENSION).find(([, type]) => type === contentType)?.[0];
  if (!extension) throw new RangeError(`no file name extension for ${contentType}`);
  return `screenshots/${workspaceId}/${screenshotId}${extension}`;
}

/**
 * `reports/audits/{hash}.pdf`, where the hash is the SHA-256 of the report's link token: whoever may
 * open the link can find the file, and the file's name does not give the link away.
 */
export const auditPdfObjectKey = (token: string): string => pdfObjectKey('audits', token);

/** `reports/clients/{hash}.pdf`: a client report's, by its own link's token. */
export const clientReportPdfObjectKey = (token: string): string => pdfObjectKey('clients', token);

function pdfObjectKey(folder: 'audits' | 'clients', token: string): string {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new RangeError('not a report link’s token');
  return `reports/${folder}/${sha256Hex(token)}.pdf`;
}

/**
 * `invoices/{id}.pdf` and `credit-notes/{id}.pdf` (step 15). They are kept for as long as the books are, so
 * whatever deletes a workspace leaves these folders alone.
 */
export function documentPdfObjectKey(kind: 'invoice' | 'credit_note', id: string): string {
  if (!UUID.test(id)) throw new RangeError('not a document’s id');
  return `${kind === 'invoice' ? 'invoices' : 'credit-notes'}/${id}.pdf`;
}

/** `books/2026-12.zip`: a month's invoices, credit notes and money, for our accountant (step 15). */
export function monthlyBooksObjectKey(month: string): string {
  if (!/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) throw new RangeError('not a month');
  return `books/${month}.zip`;
}

/** `exports/{workspace}/{export}.zip`: a copy of a workspace's data, for its Owner (step 15). */
export function dataExportObjectKey(workspaceId: string, exportId: string): string {
  if (!UUID.test(workspaceId) || !UUID.test(exportId)) throw new RangeError('not a workspace or export id');
  return `exports/${workspaceId}/${exportId}.zip`;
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
export class MemoryRawStore implements RawStore, FileStore {
  readonly label = 'memory';
  readonly objects = new Map<string, string>();
  readonly files = new Map<string, StoredFile>();

  put(key: string, body: string): Promise<void> {
    return settle(() => {
      this.objects.set(checkKey(key), body);
    });
  }

  get(key: string): Promise<string | null> {
    return settle(() => this.objects.get(checkKey(key)) ?? null);
  }

  async putFile(key: string, body: Uint8Array | Blob, contentType: string): Promise<void> {
    const bytes = new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body);
    this.files.set(checkKey(key), { body: bytes, contentType });
  }

  getFile(key: string): Promise<StoredFile | null> {
    return settle(() => this.files.get(checkKey(key)) ?? null);
  }

  async openFile(key: string): Promise<OpenedFile | null> {
    const file = await this.getFile(key);
    return file && { body: new Blob([new Uint8Array(file.body)]).stream(), contentType: file.contentType };
  }

  deleteFile(key: string): Promise<void> {
    return settle(() => {
      this.objects.delete(checkKey(key));
      this.files.delete(key);
    });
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
export class FolderRawStore implements RawStore, FileStore {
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

  /** A folder keeps no media type: the key's extension stands for it. */
  async putFile(key: string, body: Uint8Array | Blob, _contentType?: string): Promise<void> {
    const file = path.join(this.root, checkKey(key));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body instanceof Blob ? body.stream() : body);
  }

  async getFile(key: string): Promise<StoredFile | null> {
    try {
      return {
        body: new Uint8Array(await readFile(path.join(this.root, checkKey(key)))),
        contentType: typeByName(key),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async openFile(key: string): Promise<OpenedFile | null> {
    try {
      const file = await openAsBlob(path.join(this.root, checkKey(key)));
      return { body: file.stream(), contentType: typeByName(key) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async deleteFile(key: string): Promise<void> {
    await rm(path.join(this.root, checkKey(key)), { force: true });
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
export class R2RawStore implements RawStore, FileStore {
  readonly label: string;
  private readonly base: string;

  constructor(private readonly options: R2Options) {
    if (!/^[a-f0-9]{32}$/i.test(options.accountId))
      throw new RangeError('R2_ACCOUNT_ID is a 32-character id');
    this.label = `r2:${options.bucket}`;
    this.base = `https://${options.accountId}.r2.cloudflarestorage.com/${options.bucket}/`;
  }

  async put(key: string, body: string): Promise<void> {
    const response = await this.send('PUT', key, body, 'application/json');
    if (!response.ok) throw new Error(`R2 refused to store ${key} (HTTP ${response.status})`);
  }

  async get(key: string): Promise<string | null> {
    const response = await this.send('GET', key, '');
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`R2 refused to read ${key} (HTTP ${response.status})`);
    return response.text();
  }

  async putFile(key: string, body: Uint8Array | Blob, contentType: string): Promise<void> {
    const response = await this.send('PUT', key, body, contentType);
    if (!response.ok) throw new Error(`R2 refused to store ${key} (HTTP ${response.status})`);
  }

  async getFile(key: string): Promise<StoredFile | null> {
    const response = await this.send('GET', key, '');
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`R2 refused to read ${key} (HTTP ${response.status})`);
    return {
      body: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  async openFile(key: string): Promise<OpenedFile | null> {
    const response = await this.send('GET', key, '', undefined, LARGE_FILE_MS);
    if (response.status === 404) return null;
    if (!response.ok || !response.body)
      throw new Error(`R2 refused to read ${key} (HTTP ${response.status})`);
    return {
      body: response.body,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  async deleteFile(key: string): Promise<void> {
    const response = await this.send('DELETE', key, '');
    if (!response.ok && response.status !== 404)
      throw new Error(`R2 refused to delete ${key} (HTTP ${response.status})`);
  }

  private async send(
    method: 'GET' | 'PUT' | 'DELETE',
    key: string,
    body: string | Uint8Array | Blob,
    contentType?: string,
    timeoutMs = body instanceof Blob ? LARGE_FILE_MS : 30_000,
  ): Promise<Response> {
    const url = new URL(this.base + checkKey(key));
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': body instanceof Blob ? await sha256OfBlob(body) : sha256Hex(body),
      'x-amz-date': amzDate((this.options.now ?? (() => new Date()))()),
    };
    if (method === 'PUT' && contentType) headers['content-type'] = contentType;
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
      body:
        method !== 'PUT'
          ? undefined
          : typeof body === 'string' || body instanceof Blob
            ? body
            : new Blob([new Uint8Array(body)]),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
}

/** How long a file that is not held in memory may be on its way. */
const LARGE_FILE_MS = 5 * 60_000;

async function sha256OfBlob(body: Blob): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of body.stream() as ReadableStream<Uint8Array>) hash.update(chunk);
  return hash.digest('hex');
}

const sha256Hex = (data: string | Uint8Array): string =>
  typeof data === 'string'
    ? createHash('sha256').update(data, 'utf8').digest('hex')
    : createHash('sha256').update(data).digest('hex');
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
