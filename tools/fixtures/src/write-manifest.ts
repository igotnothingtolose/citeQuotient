/** `pnpm fixtures:manifest`: rewrites fixtures/MANIFEST.sha256 after new data is added on purpose. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildManifest, formatManifest, MANIFEST_PATH } from './manifest';
import { REPO_ROOT } from './paths';

const entries = buildManifest(REPO_ROOT);
writeFileSync(path.join(REPO_ROOT, MANIFEST_PATH), formatManifest(entries));
console.info(`Wrote ${MANIFEST_PATH} (${entries.length} files). Commit it together with the data it guards.`);
