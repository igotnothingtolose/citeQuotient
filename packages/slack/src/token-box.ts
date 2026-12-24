import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * How a workspace's Slack token is kept (SP-30): encrypted with a key that only the web app and the
 * worker have, and tied to the workspace it belongs to, so a box moved to another workspace's row does
 * not open there.
 */

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The key as TOKEN_ENCRYPTION_KEY holds it: 32 bytes as base64. */
function keyOf(encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes encoded as base64');
  return key;
}

const boundTo = (workspaceId: string): Buffer => Buffer.from(`slack-token:${VERSION}:${workspaceId}`);

export function sealToken(token: string, workspaceId: string, key: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyOf(key), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(boundTo(workspaceId));
  const sealed = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [VERSION, ...[iv, cipher.getAuthTag(), sealed].map((part) => part.toString('base64url'))].join('.');
}

/**
 * The token of a box; null when it does not open: another key, another workspace, or a box that was
 * changed. The reader then treats Slack as not connected.
 */
export function openToken(box: string, workspaceId: string, key: string): string | null {
  const [version, ...parts] = box.split('.');
  const [iv, tag, sealed] = parts.map((part) => Buffer.from(part, 'base64url'));
  if (version !== VERSION || parts.length !== 3 || !iv || !tag || !sealed) return null;
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
  const decipher = createDecipheriv(ALGORITHM, keyOf(key), iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(boundTo(workspaceId));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(sealed), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
