#!/usr/bin/env node
// Bundles a Node service for production (decision S01-16).
//
// The service's code and the workspace packages it imports (TypeScript source) go into one ESM file
// per entry point in dist/. The service's direct third-party dependencies stay external: the
// Dockerfile installs them next to the bundle with `pnpm deploy --prod`.
//
// Usage, from the service's folder: cq-bundle src/main.ts [src/other.ts ...]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const entryPoints = process.argv.slice(2);
if (entryPoints.length === 0) {
  console.error('usage: cq-bundle <entry.ts> [<entry.ts> ...]');
  process.exit(2);
}

const pkg = JSON.parse(readFileSync(path.resolve('package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {});
const workspace = external.filter((name) => name.startsWith('@cq/'));
if (workspace.length > 0) {
  console.error(
    `cq-bundle: ${workspace.join(', ')} must be devDependencies of ${pkg.name}: workspace packages are bundled, not installed.`,
  );
  process.exit(2);
}

await build({
  entryPoints,
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  external,
  sourcemap: true,
  legalComments: 'none',
  // Bundled CommonJS code may call require(); ESM has none, so give it one.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
