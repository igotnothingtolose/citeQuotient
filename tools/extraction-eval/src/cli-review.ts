/** Entry point: `pnpm extraction:review` (tools/extraction-eval/README.md). Never calls a model. */
import { reviewCommand } from './commands';

process.exitCode = await reviewCommand(process.argv.slice(2));
