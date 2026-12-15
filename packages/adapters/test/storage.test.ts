import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FolderRawStore, MemoryRawStore, R2RawStore, amzDate, rawObjectKey, signV4 } from '../src';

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

  it('refuses keys that could leave the raw folder', async () => {
    const store = new MemoryRawStore();
    await expect(store.put('raw/../secrets.json', '{}')).rejects.toThrow(RangeError);
    await expect(store.put('/etc/passwd', '{}')).rejects.toThrow(RangeError);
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
  });
});
