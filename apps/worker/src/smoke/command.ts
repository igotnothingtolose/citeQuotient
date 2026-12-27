import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { founderId, type WatchOptions } from './smoke';

/*
 * What the founders' commands for staging share (`pnpm pipeline:smoke`, `pnpm alerts:smoke`,
 * `pnpm billing:scenario`): each is run as `--owner <founder's email> [--wait <minutes>] [--yes]`, with the
 * staging worker running (docs/runbooks/deployment.md). It needs only DATABASE_URL, the staging database's
 * service connection, entered into the shell. Messages never show its value.
 */

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** What is typed at a prompt. Input that ends without an answer is an empty one: nobody is at the keyboard. */
async function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const ended = new Promise<string>((resolve) => prompt.once('close', () => resolve('')));
  const answer = await Promise.race([prompt.question(question), ended]);
  prompt.close();
  return answer.trim();
}

export interface FoundersRun {
  readonly sql: postgres.Sql;
  readonly ownerId: string;
  /** Which database this is, as the command says it before anything is written. */
  readonly database: string;
  /** Waits for a typed yes, unless the command came with `--yes`; without one the command ends. */
  readonly confirm: (toDo: string, refused: string) => Promise<void>;
  /** Waits for Enter, unless the command came with `--yes`. */
  readonly pause: (toDo: string) => Promise<void>;
  /** Watches for as long as `--wait` says, writing a line when something changes. */
  readonly watch: WatchOptions;
}

/**
 * Runs a command as the founder it is given. What it throws ends it with a message and exit code 1. A command
 * with words of its own takes them out of `args` first.
 */
export async function foundersCommand(
  defaults: { readonly waitMinutes: number; readonly everyMs: number },
  run: (input: FoundersRun) => Promise<void>,
  args: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      owner: { type: 'string' },
      wait: { type: 'string', default: String(defaults.waitMinutes) },
      yes: { type: 'boolean', default: false },
    },
  });

  const envFile = fileURLToPath(new URL('../../../../.env.local', import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile); // Variables set in the shell win.

  if (process.env.APP_ENV === 'production') {
    fail('APP_ENV is production: this runs against staging or a local database, never production.');
  }
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl)
    fail('Set DATABASE_URL to the staging database (`read -rs DATABASE_URL && export DATABASE_URL`).');
  const owner = values.owner?.trim();
  if (!owner) fail('Give --owner, the email address of a founder listed in platform_admins.');
  const waitMinutes = Number(values.wait);
  if (!Number.isFinite(waitMinutes) || waitMinutes <= 0 || waitMinutes > 24 * 60) {
    fail('--wait is a number of minutes, up to 1440.');
  }

  let local = false;
  try {
    local = LOCAL_HOSTS.has(new URL(databaseUrl).hostname);
  } catch {
    fail('DATABASE_URL is not a connection string.');
  }

  const sql = postgres(databaseUrl, { max: 1, prepare: false, onnotice: () => undefined });
  try {
    const ownerId = await founderId(sql, owner);
    if (!ownerId) {
      fail(
        'No founder has that address: the smoke workspaces belong to a founder in platform_admins ' +
          '(docs/runbooks/deployment.md, "Founders’ access to /admin").',
      );
    }
    await run({
      sql,
      ownerId,
      database: local ? 'this machine’s (DATABASE_URL points here)' : 'the remote one in DATABASE_URL',
      confirm: async (toDo, refused) => {
        if (values.yes) return;
        if ((await ask(`Type yes to ${toDo}: `)).toLowerCase() !== 'yes') fail(refused);
      },
      pause: async (toDo) => {
        if (!values.yes) await ask(`Press Enter ${toDo}: `);
      },
      watch: {
        timeoutMs: waitMinutes * 60_000,
        everyMs: defaults.everyMs,
        now: () => new Date(),
        sleep: (ms) => sleep(ms),
        log: (line) => console.log(line),
      },
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
