import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  FolderRawStore,
  MemoryRawStore,
  R2RawStore,
  amzDate,
  auditPdfObjectKey,
  clientReportPdfObjectKey,
  dataExportObjectKey,
  documentPdfObjectKey,
  monthlyBooksObjectKey,
  rawObjectKey,
  screenshotObjectKey,
  signV4,
} from '../src';

const WS = '6f1c2a3b-0000-4000-8000-000000000001';
const SHOT = '5c000000-0000-4000-8000-000000000001';
/** The first bytes of a PNG file, enough to stand for one. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0xff]);

// AWS's documented example credentials (Signature Version 4 examples for S3), not real keys.
const EXAMPLE = {
  accessKeyId: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('signV4 (AWS Signature Version 4)', () => {
  it("matches AWS's GET Object example", () => {
    const authorization = signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers: {
        host: 'examplebucket.s3.amazonaws.com',
        range: 'bytes=0-9',
        'x-amz-content-sha256': EMPTY_SHA256,
        'x-amz-date': '20130524T000000Z',
      },
      ...EXAMPLE,
      region: 'us-east-1',
      service: 's3',
    });
    expect(authorization).toBe(
      `AWS4-HMAC-SHA256 Credential=${EXAMPLE.accessKeyId}/20130524/us-east-1/s3/aws4_request, ` +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it("matches AWS's PUT Object example, with a character that must be encoded in the path", () => {
    const authorization = signV4({
      method: 'PUT',
      url: new URL('https://examplebucket.s3.amazonaws.com/test$file.text'),
      headers: {
        date: 'Fri, 24 May 2013 00:00:00 GMT',
        host: 'examplebucket.s3.amazonaws.com',
        'x-amz-content-sha256': '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
        'x-amz-date': '20130524T000000Z',
        'x-amz-storage-class': 'REDUCED_REDUNDANCY',
      },
      ...EXAMPLE,
      region: 'us-east-1',
      service: 's3',
    });
    expect(authorization).toContain(
      'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    );
  });

  it('writes the date as AWS reads it', () => {
    expect(amzDate(new Date('2026-12-15T09:05:07.123Z'))).toBe('20261215T090507Z');
  });
});

describe('raw object keys (section 4.4)', () => {
  it('files a raw answer by engine and the UTC day it was posted', () => {
    expect(
      rawObjectKey('ai_mode', '12041755-1535-0603-0000-8b1d2c1d5fd2', new Date('2026-12-04T23:59:59Z')),
    ).toBe('raw/dataforseo/ai_mode/2026/12/04/12041755-1535-0603-0000-8b1d2c1d5fd2.json');
    expect(() => rawObjectKey('chatgpt', '../../etc/passwd', new Date())).toThrow(RangeError);
  });
});

describe('screenshot object keys (step 09 section 4.3)', () => {
  it('files a screenshot under its workspace, with its type’s extension', () => {
    expect(screenshotObjectKey(WS, SHOT, 'image/png')).toBe(`screenshots/${WS}/${SHOT}.png`);
    expect(screenshotObjectKey(WS, SHOT, 'image/jpeg')).toBe(`screenshots/${WS}/${SHOT}.jpg`);
    expect(screenshotObjectKey(WS, SHOT, 'image/webp')).toBe(`screenshots/${WS}/${SHOT}.webp`);
    expect(() => screenshotObjectKey(WS, SHOT, 'image/svg+xml')).toThrow(RangeError);
    expect(() => screenshotObjectKey('../..', SHOT, 'image/png')).toThrow(RangeError);
    expect(() => screenshotObjectKey(WS, 'x/../../y', 'image/png')).toThrow(RangeError);
  });
});

describe('audits’ and client reports’ PDFs (step 10 section 4.5, step 13 section 4.5)', () => {
  const token = 'test-audit-report-token'.padEnd(43, '0');

  it.each([
    ['audits', auditPdfObjectKey],
    ['clients', clientReportPdfObjectKey],
  ])('are found with the report’s link, which their name does not give away: %s', (folder, keyOf) => {
    const key = keyOf(token);
    expect(key).toBe(`reports/${folder}/${createHash('sha256').update(token).digest('hex')}.pdf`);
    expect(key).not.toContain(token);
    for (const other of ['', token.slice(1), `${token}/x`, '../'.repeat(15).slice(0, 43)])
      expect(() => keyOf(other)).toThrow(RangeError);
  });

  it('keep their type in the local folder, which screenshots do not take for an image', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'cq-pdf-'));
    try {
      const store = new FolderRawStore(folder);
      await store.putFile(auditPdfObjectKey(token), new TextEncoder().encode('%PDF-'), 'application/pdf');
      expect((await store.getFile(auditPdfObjectKey(token)))?.contentType).toBe('application/pdf');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    expect(() => screenshotObjectKey(WS, SHOT, 'application/pdf')).toThrow(RangeError);
  });
});

describe('the PDFs of invoices and credit notes (step 15 section 4.3)', () => {
  it('are kept under the document’s own id, each kind in a folder of its own', () => {
    expect(documentPdfObjectKey('invoice', SHOT)).toBe(`invoices/${SHOT}.pdf`);
    expect(documentPdfObjectKey('credit_note', SHOT)).toBe(`credit-notes/${SHOT}.pdf`);
    for (const other of ['', '../..', `${SHOT}/x`, 'INV/2026-27/0142'])
      expect(() => documentPdfObjectKey('invoice', other)).toThrow(RangeError);
  });
});

describe('the books of a month (step 15 section 4.3)', () => {
  it('are kept under the month, and nowhere else', () => {
    expect(monthlyBooksObjectKey('2026-12')).toBe('books/2026-12.zip');
    for (const other of ['', '2026', '2026-13', '2026-1', '../2026-12', '2026-12/x', '1999-12'])
      expect(() => monthlyBooksObjectKey(other)).toThrow(RangeError);
  });
});

describe('copies of a workspace’s data (step 15 section 4.7)', () => {
  it('are kept under the workspace, and nowhere else', () => {
    expect(dataExportObjectKey(WS, SHOT)).toBe(`exports/${WS}/${SHOT}.zip`);
    for (const other of ['', '../..', `${SHOT}/x`]) {
      expect(() => dataExportObjectKey(WS, other)).toThrow(RangeError);
      expect(() => dataExportObjectKey(other, SHOT)).toThrow(RangeError);
    }
  });

  it('come and go as files on disk, in the local folder and in memory', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'cq-export-'));
    try {
      const key = dataExportObjectKey(WS, SHOT);
      for (const store of [new FolderRawStore(folder), new MemoryRawStore()]) {
        expect(await store.openFile(key)).toBeNull();
        await store.putFile(key, new Blob([PNG]), 'application/zip');
        const opened = await store.openFile(key);
        expect(opened?.contentType).toBe('application/zip');
        expect(new Uint8Array(await new Response(opened!.body).arrayBuffer())).toEqual(PNG);
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe('R2RawStore', () => {
  const accountId = 'a'.repeat(32);

  it('puts and gets objects in the bucket through the S3 API, signed', async () => {
    const calls: Array<{ url: string; method: string; headers: Headers; body: unknown }> = [];
    const answers = [
      new Response(null, { status: 200 }),
      new Response('{"x":1}'),
      new Response('', { status: 404 }),
    ];
    const fakeFetch = ((url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: url instanceof Request ? url.url : url.toString(),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      return Promise.resolve(answers.shift() ?? new Response('', { status: 500 }));
    }) as typeof fetch;
    const store = new R2RawStore({
      accountId,
      accessKeyId: 'access-key-id',
      secretAccessKey: 'not-a-real-secret',
      bucket: 'cq-staging',
      fetch: fakeFetch,
      now: () => new Date('2026-12-15T09:00:00Z'),
    });
    await store.put('raw/dataforseo/chatgpt/2026/12/15/t1.json', '{"x":1}');
    expect(await store.get('raw/dataforseo/chatgpt/2026/12/15/t1.json')).toBe('{"x":1}');
    expect(await store.get('raw/missing.json')).toBeNull();

    expect(calls[0]).toMatchObject({
      url: `https://${accountId}.r2.cloudflarestorage.com/cq-staging/raw/dataforseo/chatgpt/2026/12/15/t1.json`,
      method: 'PUT',
      body: '{"x":1}',
    });
    const authorization = calls[0]?.headers.get('authorization') ?? '';
    expect(authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=access-key-id\/20261215\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(authorization).not.toContain('not-a-real-secret');
    expect(calls[0]?.headers.get('x-amz-date')).toBe('20261215T090000Z');
    expect(store.label).toBe('r2:cq-staging');
  });

  it('puts and gets files with their media type, the payload hash taken over the bytes', async () => {
    const calls: Array<{ method: string; headers: Headers; body: unknown }> = [];
    const answers = [
      new Response(null, { status: 200 }),
      new Response(PNG, { headers: { 'content-type': 'image/png' } }),
      new Response('', { status: 404 }),
    ];
    const fakeFetch = ((_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body });
      return Promise.resolve(answers.shift() ?? new Response('', { status: 500 }));
    }) as typeof fetch;
    const store = new R2RawStore({
      accountId,
      accessKeyId: 'access-key-id',
      secretAccessKey: 'not-a-real-secret',
      bucket: 'cq-staging',
      fetch: fakeFetch,
      now: () => new Date('2026-12-15T09:00:00Z'),
    });
    const key = screenshotObjectKey(WS, SHOT, 'image/png');
    await store.putFile(key, PNG, 'image/png');
    const file = await store.getFile(key);
    expect(file?.contentType).toBe('image/png');
    expect([...(file?.body ?? [])]).toEqual([...PNG]);
    expect(await store.getFile(`screenshots/${WS}/missing.png`)).toBeNull();

    const put = calls[0]!;
    expect(put.method).toBe('PUT');
    expect(put.headers.get('content-type')).toBe('image/png');
    expect(put.headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(PNG).digest('hex'));
    expect(
      new Uint8Array(await new Response(put.body as ConstructorParameters<typeof Response>[0]).arrayBuffer()),
    ).toEqual(PNG);
    expect(put.headers.get('authorization')).toContain(
      'SignedHeaders=content-type;host;x-amz-content-sha256',
    );
    expect(calls[1]?.method).toBe('GET');
  });

  it('sends a file from disk with its hash, and passes a large one on as it arrives (step 15)', async () => {
    const calls: Array<{ method: string; headers: Headers; body: unknown }> = [];
    const answers = [
      new Response(null, { status: 200 }),
      new Response(PNG, { headers: { 'content-type': 'application/zip' } }),
      new Response('', { status: 404 }),
      new Response('', { status: 503 }),
    ];
    const fakeFetch = ((_url: string | URL | Request, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body });
      return Promise.resolve(answers.shift()!);
    }) as typeof fetch;
    const store = new R2RawStore({
      accountId,
      accessKeyId: 'access-key-id',
      secretAccessKey: 'not-a-real-secret',
      bucket: 'cq-staging',
      fetch: fakeFetch,
    });
    const key = dataExportObjectKey(WS, SHOT);
    const file = new Blob([PNG]);
    await store.putFile(key, file, 'application/zip');
    expect(calls[0]?.headers.get('x-amz-content-sha256')).toBe(
      createHash('sha256').update(PNG).digest('hex'),
    );
    expect(calls[0]?.headers.get('content-type')).toBe('application/zip');
    // The file itself, not a copy of it in memory.
    expect(calls[0]?.body).toBe(file);

    const opened = await store.openFile(key);
    expect(opened?.contentType).toBe('application/zip');
    expect(new Uint8Array(await new Response(opened!.body).arrayBuffer())).toEqual(PNG);
    expect(await store.openFile(key)).toBeNull();
    await expect(store.openFile(key)).rejects.toThrow(/refused to read .*HTTP 503/);
  });

  it('deletes an object, and takes one that is already gone as deleted (step 10 section 4.6)', async () => {
    const calls: Array<{ url: string; method: string; body: unknown; signed: string }> = [];
    const answers = [
      new Response(null, { status: 204 }),
      new Response('', { status: 404 }),
      new Response('', { status: 503 }),
    ];
    const fakeFetch = ((url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: url instanceof Request ? url.url : url.toString(),
        method: init?.method ?? 'GET',
        body: init?.body,
        signed: new Headers(init?.headers).get('authorization') ?? '',
      });
      return Promise.resolve(answers.shift()!);
    }) as typeof fetch;
    const store = new R2RawStore({
      accountId,
      accessKeyId: 'access-key-id',
      secretAccessKey: 'not-a-real-secret',
      bucket: 'cq-staging',
      fetch: fakeFetch,
    });
    const key = 'raw/dataforseo/chatgpt/2026/12/15/t1.json';
    await store.deleteFile(key);
    await store.deleteFile(key);
    await expect(store.deleteFile(key)).rejects.toThrow(/refused to delete .*HTTP 503/);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({
      url: `https://${accountId}.r2.cloudflarestorage.com/cq-staging/${key}`,
      method: 'DELETE',
      body: undefined,
    });
    expect(calls[0]?.signed).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date');
    await expect(store.deleteFile('raw/../secrets.json')).rejects.toThrow(RangeError);
  });

  it('refuses keys that could leave the raw folder', async () => {
    const store = new MemoryRawStore();
    await expect(store.put('raw/../secrets.json', '{}')).rejects.toThrow(RangeError);
    await expect(store.put('/etc/passwd', '{}')).rejects.toThrow(RangeError);
    await expect(store.putFile('screenshots/../../x.png', PNG, 'image/png')).rejects.toThrow(RangeError);
  });

  it('keeps files in memory for tests, apart from raw answers', async () => {
    const store = new MemoryRawStore();
    await store.putFile(`screenshots/${WS}/${SHOT}.png`, PNG, 'image/png');
    expect(await store.getFile(`screenshots/${WS}/${SHOT}.png`)).toEqual({
      body: PNG,
      contentType: 'image/png',
    });
    expect(await store.get(`screenshots/${WS}/${SHOT}.png`)).toBeNull();
    expect(await store.getFile('screenshots/none.png')).toBeNull();
    await store.put('raw/t1.json', '{}');
    await store.deleteFile('raw/t1.json');
    await store.deleteFile(`screenshots/${WS}/${SHOT}.png`);
    expect([store.objects.size, store.files.size]).toEqual([0, 0]);
  });
});

describe('FolderRawStore', () => {
  let root = '';
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('writes raw answers under a local folder for development', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cq-raw-'));
    const store = new FolderRawStore(root);
    await store.put('raw/dataforseo/gemini/2026/12/04/t2.json', '{"ok":true}');
    expect(await store.get('raw/dataforseo/gemini/2026/12/04/t2.json')).toBe('{"ok":true}');
    expect(await store.get('raw/dataforseo/gemini/2026/12/04/none.json')).toBeNull();
    // Screenshots too, their type read back from the file name.
    await store.putFile(`screenshots/${WS}/${SHOT}.png`, PNG, 'image/png');
    expect(await store.getFile(`screenshots/${WS}/${SHOT}.png`)).toEqual({
      body: PNG,
      contentType: 'image/png',
    });
    expect(await store.getFile(`screenshots/${WS}/none.png`)).toBeNull();
    await store.deleteFile(`screenshots/${WS}/${SHOT}.png`);
    await store.deleteFile(`screenshots/${WS}/${SHOT}.png`);
    expect(await store.getFile(`screenshots/${WS}/${SHOT}.png`)).toBeNull();
  });
});
