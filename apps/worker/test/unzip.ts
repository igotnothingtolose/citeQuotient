import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/* A ZIP file is for other programs to open, so another program, `unzip`, reads ours. */

export const unzip = async (...args: string[]): Promise<Buffer> =>
  (await promisify(execFile)('unzip', args, { encoding: 'buffer', maxBuffer: 64_000_000 })).stdout;

/** Every file in a ZIP file as text, by its name. */
export async function filesIn(zip: Uint8Array): Promise<Map<string, string>> {
  const folder = await mkdtemp(path.join(tmpdir(), 'cq-unzip-'));
  try {
    const file = path.join(folder, 'it.zip');
    await writeFile(file, zip);
    const names = (await unzip('-Z1', file)).toString().trimEnd().split('\n');
    const files = new Map<string, string>();
    for (const name of names) files.set(name, (await unzip('-p', file, name)).toString('utf8'));
    return files;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
