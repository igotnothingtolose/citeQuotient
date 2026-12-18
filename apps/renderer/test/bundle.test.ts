import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

describe('package layout for bundling (decision S01-16)', () => {
  it('keeps workspace packages out of the runtime dependencies, because they are bundled', () => {
    expect(Object.keys(pkg.dependencies ?? {}).filter((name) => name.startsWith('@cq/'))).toEqual([]);
    expect(Object.keys(pkg.devDependencies ?? {})).toEqual(
      expect.arrayContaining(['@cq/build-tools', '@cq/config', '@cq/core']),
    );
  });
});
