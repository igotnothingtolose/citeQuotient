/**
 * Fails when the Supabase service-role key could reach the web app (SP-05; step 03 section 4.4 and
 * its acceptance criterion "the service-role key is absent from the web bundle"). Run after
 * `pnpm build` with `pnpm --filter @cq/web check:bundle`:
 *
 * 1. The app's own source never names the key's variable, the service role or a Supabase secret key.
 * 2. The build output (.next, less its cache) holds no service-role token and no secret key; and
 *    when the build ran with a marker value in SUPABASE_SERVICE_ROLE_KEY, as CI's does, not that
 *    marker either, so code that inlined the variable into the build is caught.
 *
 * Plain TypeScript that Node runs as it is (type stripping), with no dependencies.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Finding {
  readonly file: string;
  readonly problem: string;
}

const NAMES_SERVICE_ROLE = /SUPABASE_SERVICE_ROLE_KEY|service_role|sb_secret_/;
const SECRET_KEY = /sb_secret_[A-Za-z0-9_-]{8,}/;
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const SOURCE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css)$/;
const NOT_APP_SOURCE = new Set(['node_modules', '.next', '.turbo', 'coverage', 'scripts', 'test']);

/** The role a JWT's payload claims, if it decodes. */
export function jwtRole(payload: string): unknown {
  try {
    return (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { role?: unknown }).role;
  } catch {
    return undefined;
  }
}

/** What is wrong with one file of the build output. */
export function scanBuiltFile(text: string, marker?: string): string[] {
  const problems: string[] = [];
  if (marker && text.includes(marker)) {
    problems.push('holds the SUPABASE_SERVICE_ROLE_KEY value the build ran with');
  }
  if (SECRET_KEY.test(text)) problems.push('holds a Supabase secret key (sb_secret_…)');
  for (const match of text.matchAll(JWT)) {
    if (jwtRole(match[1] ?? '') === 'service_role') {
      problems.push('holds a service-role token');
      break;
    }
  }
  return problems;
}

function* walk(dir: string, skipDir: (path: string) => boolean): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDir(path)) yield* walk(path, skipDir);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

/** Every finding for the app in `appDir`, built into `appDir/.next`. */
export function checkBundle(appDir: string, marker?: string): Finding[] {
  const build = join(appDir, '.next');
  if (!existsSync(join(build, 'BUILD_ID'))) {
    return [{ file: '.next', problem: 'there is no build to check: run pnpm build first' }];
  }
  const findings: Finding[] = [];
  const cache = join(build, 'cache');
  for (const file of walk(build, (path) => path === cache)) {
    for (const problem of scanBuiltFile(readFileSync(file, 'latin1'), marker)) {
      findings.push({ file: relative(appDir, file), problem });
    }
  }
  for (const file of walk(appDir, (path) => NOT_APP_SOURCE.has(relative(appDir, path)))) {
    if (!SOURCE_FILE.test(file) || /\.test\.tsx?$/.test(file)) continue;
    if (NAMES_SERVICE_ROLE.test(readFileSync(file, 'utf8'))) {
      findings.push({
        file: relative(appDir, file),
        problem: 'names the service-role key or role, which the web app must never use',
      });
    }
  }
  return findings;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appDir = fileURLToPath(new URL('..', import.meta.url));
  const marker = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || undefined;
  const findings = checkBundle(appDir, marker);
  for (const finding of findings) console.error(`${finding.file}: ${finding.problem}`);
  if (findings.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(
      `The service-role key is absent from the web app's source and build${marker ? ', marker included' : ''}.`,
    );
  }
}
