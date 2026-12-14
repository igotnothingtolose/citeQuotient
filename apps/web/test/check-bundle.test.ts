import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkBundle, scanBuiltFile } from '../scripts/check-bundle';

const MARKER = 'bundle-check-123-1';

/** A JWT-shaped token claiming `role`, built here so no token-like text sits in the repository. */
function token(role: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: 'supabase', role })}.c2lnbmF0dXJlLWJ5dGVz`;
}

describe('scanBuiltFile', () => {
  it('finds the marker, a service-role token or a secret key', () => {
    expect(scanBuiltFile(`const k="${MARKER}"`, MARKER)).toEqual([
      'holds the SUPABASE_SERVICE_ROLE_KEY value the build ran with',
    ]);
    expect(scanBuiltFile(`fetch(u,{headers:{apikey:"${token('service_role')}"}})`)).toEqual([
      'holds a service-role token',
    ]);
    expect(scanBuiltFile('const k="sb_secret_abcdefghijkl"')).toEqual([
      'holds a Supabase secret key (sb_secret_…)',
    ]);
  });

  it('leaves the anon key and ordinary code alone', () => {
    expect(scanBuiltFile(`const anon="${token('anon')}"`, MARKER)).toEqual([]);
    expect(scanBuiltFile('export default function Page() {}', MARKER)).toEqual([]);
  });
});

describe('checkBundle', () => {
  let app: string;
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), text);
  };

  beforeEach(() => {
    app = mkdtempSync(join(tmpdir(), 'cq-bundle-'));
    put('.next/BUILD_ID', 'build-1');
    put('.next/static/chunks/main.js', 'console.log("hello")');
    put('app/page.tsx', 'export default function Page() { return null; }');
  });

  afterEach(() => {
    rmSync(app, { recursive: true, force: true });
  });

  it('passes a clean build', () => {
    expect(checkBundle(app, MARKER)).toEqual([]);
  });

  it('fails when the build holds the marker, outside the build cache', () => {
    put('.next/cache/webpack/x.pack', MARKER);
    expect(checkBundle(app, MARKER)).toEqual([]);
    put('.next/server/app/page.js', `process.env.KEY="${MARKER}"`);
    expect(checkBundle(app, MARKER)).toEqual([
      {
        file: '.next/server/app/page.js',
        problem: 'holds the SUPABASE_SERVICE_ROLE_KEY value the build ran with',
      },
    ]);
  });

  it("fails when the app's source names the service-role key, but not its tests", () => {
    put('test/env.test.ts', "vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'x')");
    put('lib/admin.test.ts', 'SUPABASE_SERVICE_ROLE_KEY');
    expect(checkBundle(app)).toEqual([]);
    put('lib/admin.ts', 'const key = process.env.SUPABASE_SERVICE_ROLE_KEY;');
    expect(checkBundle(app)).toEqual([
      {
        file: 'lib/admin.ts',
        problem: 'names the service-role key or role, which the web app must never use',
      },
    ]);
  });

  it('refuses to pass without a build', () => {
    rmSync(join(app, '.next'), { recursive: true });
    expect(checkBundle(app)).toEqual([
      { file: '.next', problem: 'there is no build to check: run pnpm build first' },
    ]);
  });
});
