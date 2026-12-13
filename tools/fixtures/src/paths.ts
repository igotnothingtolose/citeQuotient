import { fileURLToPath } from 'node:url';

/** The repository root, where fixtures/ and tools/ live. */
export const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
