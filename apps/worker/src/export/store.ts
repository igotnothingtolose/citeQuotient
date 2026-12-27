import { openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FileStore } from '@cq/adapters';
import { ZipFile } from './zip';

/**
 * Puts a ZIP file together on disk, because it may be more than this service has memory for, and then in our
 * storage under `key` (step 15). Its size in bytes.
 */
export async function storeZip(
  files: FileStore,
  key: string,
  at: Date,
  fill: (zip: ZipFile) => Promise<void>,
): Promise<number> {
  const folder = await mkdtemp(path.join(tmpdir(), 'cq-export-'));
  try {
    const file = path.join(folder, 'export.zip');
    const zip = await ZipFile.create(file, at);
    let bytes;
    try {
      await fill(zip);
      bytes = await zip.finish();
    } catch (error) {
      await zip.abandon();
      throw error;
    }
    await files.putFile(key, await openAsBlob(file), 'application/zip');
    return bytes;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
