/**
 * Entry point: `pnpm extraction:eval` (tools/extraction-eval/README.md). With --model it spends
 * Anthropic or Gemini credit, so it asks first and reads the key from this shell only.
 */
import { createInterface } from 'node:readline/promises';
import { evalCommand } from './commands';

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase() === 'yes';
  } finally {
    rl.close();
  }
}

process.exitCode = await evalCommand(process.argv.slice(2), { env: process.env, confirm });
