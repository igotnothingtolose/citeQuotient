/** Entry point: `pnpm extraction:sheets` (tools/extraction-eval/README.md). Reads the fixtures only. */
import { sheetsCommand } from './commands';

process.exitCode = await sheetsCommand(process.argv.slice(2));
