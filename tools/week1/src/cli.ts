/**
 * Entry point: `pnpm week1 <test> <command> [options]` from the repository root. See commands.ts
 * and tools/week1/README.md.
 */
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { runCli } from './commands';
import { REPO_ROOT, RUNS_DIR } from './runs';
import { systemClock } from './tasks';

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

process.exitCode = await runCli(process.argv.slice(2), {
  env: process.env,
  fetch: globalThis.fetch,
  log: (line) => console.info(line),
  confirm,
  clock: systemClock,
  runsDir: RUNS_DIR,
  docsDataDir: path.join(REPO_ROOT, 'docs/data'),
});
