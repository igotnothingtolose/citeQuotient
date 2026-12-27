import { isUnderWay, prepareScenario, runScenario } from './billing';
import { CUSTOMERS, SCENARIO_WORDS, SCENARIOS } from './billing-steps';
import { foundersCommand } from './command';

/*
 * `pnpm billing:scenario <inr|usd|gbp|late> --owner <founder's email> [--wait <minutes>] [--yes] [--new]`
 * (step 15): see `./billing`.
 */

const [word, ...args] = process.argv.slice(2);
const scenario = SCENARIOS.find((name) => name === word);
if (!scenario) {
  console.error(
    `Say which scenario: pnpm billing:scenario <${SCENARIOS.join('|')}> --owner <founder's email>\n` +
      SCENARIOS.map((name) => `  ${name.padEnd(5)} ${SCENARIO_WORDS[name]}.`).join('\n'),
  );
  process.exit(1);
}
const anew = args.includes('--new');

await foundersCommand(
  { waitMinutes: 30, everyMs: 5_000 },
  async ({ sql, ownerId, database, confirm, pause, watch }) => {
    const now = watch.now();
    const goesOn = !anew && (await isUnderWay(sql, ownerId, scenario, now));
    const { workspace } = CUSTOMERS[scenario];
    console.log(
      `Database: ${database}.\n` +
        `${SCENARIO_WORDS[scenario]}.\n` +
        `You are its Owner, in ${goesOn ? `the workspace “${workspace}”, where the last run stopped` : `a new workspace “${workspace}”`}.\n` +
        'This command says what to press, and moves the dates of that workspace’s plan so that a month passes at once.\n' +
        'It is for staging alone, with Razorpay’s Test Mode, where no money moves. That forgets a saved card after three days, so finish within them.',
    );
    await confirm('start', 'Nothing was changed.');

    const run = await prepareScenario(sql, ownerId, scenario, { anew, now });
    console.log(
      `\nOpen /w/${run.workspaceId}/billing in the staging web app, signed in with the address you gave, and keep it open.`,
    );
    const goOn = () => pause('for the next step');
    if (!(await runScenario(sql, run, { watch, goOn }))) process.exitCode = 1;
  },
  args.filter((arg) => arg !== '--new'),
);
