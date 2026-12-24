import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openToken, sealToken } from '../src/token-box';

// How a workspace's Slack token is kept (SP-30). The tokens are made up.

const KEY = randomBytes(32).toString('base64');
const TOKEN = 'a-bot-token-of-slack-for-this-test';
const WORKSPACE = '0b5c1d2e-7f3a-4b1c-8d2e-000000000001';
const ANOTHER = '0b5c1d2e-7f3a-4b1c-8d2e-000000000002';

describe('a sealed token', () => {
  it('opens with the same key, for the same workspace', () => {
    const box = sealToken(TOKEN, WORKSPACE, KEY);
    expect(box).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(box).not.toContain(TOKEN);
    expect(Buffer.from(box.split('.')[3]!, 'base64url').toString()).not.toContain(TOKEN);
    expect(openToken(box, WORKSPACE, KEY)).toBe(TOKEN);
  });

  it('is another box each time, so two alike cannot be told', () => {
    expect(sealToken(TOKEN, WORKSPACE, KEY)).not.toBe(sealToken(TOKEN, WORKSPACE, KEY));
  });

  it('does not open for another workspace, with another key, or once it was changed', () => {
    const box = sealToken(TOKEN, WORKSPACE, KEY);
    expect(openToken(box, ANOTHER, KEY)).toBeNull();
    expect(openToken(box, WORKSPACE, randomBytes(32).toString('base64'))).toBeNull();
    const [version, iv, tag, sealed] = box.split('.') as [string, string, string, string];
    const other = Buffer.from(sealed, 'base64url');
    other[0]! ^= 1;
    expect(openToken([version, iv, tag, other.toString('base64url')].join('.'), WORKSPACE, KEY)).toBeNull();
    // A shortened tag would be easier to guess.
    const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url');
    expect(openToken([version, iv, short, sealed].join('.'), WORKSPACE, KEY)).toBeNull();
  });

  it('reads nothing into what is no box', () => {
    for (const box of ['', 'v1', 'v1.a.b', 'v2.a.b.c', `${sealToken(TOKEN, WORKSPACE, KEY)}.more`, TOKEN])
      expect(openToken(box, WORKSPACE, KEY)).toBeNull();
  });

  it('takes no key of another length, and does not repeat it', () => {
    const short = randomBytes(16).toString('base64');
    expect(() => sealToken(TOKEN, WORKSPACE, short)).toThrow('32 bytes');
    expect(() => sealToken(TOKEN, WORKSPACE, short)).not.toThrow(short);
  });
});
