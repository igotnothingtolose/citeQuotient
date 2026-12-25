import { SAMPLE_CLIENT } from '@cq/alerts/sample';
import {
  ALERT_SMOKE_WORKSPACE,
  alertSmokeDone,
  alertSmokeReport,
  fileSamples,
  prepareAlertSmoke,
  watchAlertSmoke,
} from './alerts';
import { foundersCommand } from './command';

/* `pnpm alerts:smoke --owner <founder's email> [--wait <minutes>] [--yes]` (step 14): see `./alerts`. */

await foundersCommand(
  { waitMinutes: 5, everyMs: 5_000 },
  async ({ sql, ownerId, database, confirm, watch }) => {
    console.log(
      `Database: ${database}.\n` +
        `${SAMPLE_CLIENT} in your own workspace “${ALERT_SMOKE_WORKSPACE}” gets F7’s three sample alerts, in place of ` +
        'any it has: a share-of-voice drop, a new rival and a wrong fact. The worker sends them within a minute ' +
        'to the people on its list and to its Slack channel. Nothing is asked of DataForSEO.',
    );
    await confirm('send them', 'Nothing was sent.');

    const project = await prepareAlertSmoke(sql, ownerId);
    await fileSamples(sql, project, new Date());
    const status = await watchAlertSmoke(sql, project, watch);
    for (const line of alertSmokeReport(status, project)) console.log(line);
    if (!alertSmokeDone(status)) process.exitCode = 1;
  },
);
