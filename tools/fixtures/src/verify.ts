/**
 * `pnpm fixtures:verify` (step 01 section 8, item 7): every guarded file matches
 * fixtures/MANIFEST.sha256, and the real answers count 90 per engine, as surface_overview.csv says.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { answersPerEngine, ENGINES } from './answers';
import { parseCsvRecords } from './csv';
import { guardedFiles, MANIFEST_PATH, verifyManifest } from './manifest';
import { REPO_ROOT } from './paths';

const failures: string[] = [];

const problems = verifyManifest(REPO_ROOT);
if (problems.length === 0) {
  console.info(`${MANIFEST_PATH}: all ${guardedFiles(REPO_ROOT).length} files match.`);
} else {
  failures.push(`${MANIFEST_PATH}: ${problems.length} problem(s).`);
  for (const { file, problem } of problems) failures.push(`  - ${file}: ${problem}`);
}

const overview = parseCsvRecords(
  readFileSync(path.join(REPO_ROOT, 'fixtures/dataforseo-2026-12-04/surface_overview.csv'), 'utf8'),
);
for (const set of ['dataforseo-2026-12-04', 'dataforseo-sandbox']) {
  const counts = answersPerEngine(path.join(REPO_ROOT, 'fixtures', set, 'raw'));
  const total = ENGINES.reduce((sum, engine) => sum + counts[engine], 0);
  console.info(
    `fixtures/${set}/raw: ${total} answers (${ENGINES.map((engine) => `${engine} ${counts[engine]}`).join(', ')})`,
  );
  for (const engine of ENGINES) {
    const expected = Number(overview.find((row) => row.surface === engine)?.collected);
    if (counts[engine] !== expected) {
      failures.push(
        `fixtures/${set}/raw: ${counts[engine]} ${engine} answers; surface_overview.csv says ${expected}`,
      );
    }
  }
}

if (failures.length > 0) {
  for (const line of failures) console.error(line);
  console.error(
    'Captured data is never edited. To add new data on purpose, run pnpm fixtures:manifest and commit both.',
  );
  process.exit(1);
}
