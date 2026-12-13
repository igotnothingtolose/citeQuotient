import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** The checksum manifest, relative to the repository root. */
export const MANIFEST_PATH = 'fixtures/MANIFEST.sha256';

/** Not guarded: the manifest itself, and the fixtures README, which is documentation. */
const UNGUARDED = new Set([MANIFEST_PATH, 'fixtures/README.md']);

/** Copied verbatim from the test-data folder with the fixtures (step 01 section 4.7). */
const ALSO_GUARDED = ['tools/run_test/README.md', 'tools/run_test/run_test.py'];

export interface ManifestEntry {
  readonly hash: string;
  readonly file: string;
}

export interface ManifestProblem {
  readonly file: string;
  readonly problem: 'changed' | 'missing' | 'not in the manifest';
}

export const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Every file the manifest must cover, relative to `root`, sorted. Finder's .DS_Store files are never committed. */
export function guardedFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (entry.name !== '.DS_Store' && !UNGUARDED.has(file)) files.push(file);
    }
  };
  walk('fixtures');
  return [...files, ...ALSO_GUARDED.filter((file) => existsSync(path.join(root, file)))].sort();
}

export function buildManifest(root: string): ManifestEntry[] {
  return guardedFiles(root).map((file) => ({ hash: sha256(path.join(root, file)), file }));
}

/** `sha256sum` format, so `shasum -a 256 -c fixtures/MANIFEST.sha256` checks it too, from the repository root. */
export function formatManifest(entries: readonly ManifestEntry[]): string {
  return entries.map(({ hash, file }) => `${hash}  ${file}\n`).join('');
}

export function parseManifest(text: string): ManifestEntry[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line, index) => {
      const match = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
      if (!match?.[1] || !match[2])
        throw new Error(`${MANIFEST_PATH} line ${index + 1} is not "<sha256>  <path>"`);
      return { hash: match[1], file: match[2] };
    });
}

/** Compares the files under `root` with its manifest: every listed file unchanged, and nothing unlisted. */
export function verifyManifest(root: string): ManifestProblem[] {
  const entries = parseManifest(readFileSync(path.join(root, MANIFEST_PATH), 'utf8'));
  const listed = new Set(entries.map((entry) => entry.file));
  const problems: ManifestProblem[] = [];
  for (const { hash, file } of entries) {
    const full = path.join(root, file);
    if (!existsSync(full)) problems.push({ file, problem: 'missing' });
    else if (sha256(full) !== hash) problems.push({ file, problem: 'changed' });
  }
  for (const file of guardedFiles(root)) {
    if (!listed.has(file)) problems.push({ file, problem: 'not in the manifest' });
  }
  return problems;
}
