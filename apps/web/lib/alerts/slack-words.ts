import { PRODUCT } from '@cq/ui';

/*
 * What came of connecting Slack or giving it up (step 14; F7-06). Slack sends the browser back to a route
 * that has no page of its own, so the outcome travels in the address of the rules tab (`?slack=declined`),
 * and only these are ever shown.
 */

export interface SlackOutcomeWords {
  readonly tone: 'acc' | 'info' | 'warn';
  readonly words: string;
}

const words = <Name extends string>(outcomes: Record<Name, SlackOutcomeWords>) => outcomes;

export const SLACK_OUTCOMES = words({
  connected: { tone: 'acc', words: 'Slack is connected. Choose the channel of each project.' },
  declined: { tone: 'info', words: 'Slack was not connected: our app was not approved there.' },
  expired: {
    tone: 'warn',
    words: 'Slack was not connected: that took more than 10 minutes, or began in another browser. Try again.',
  },
  organisation: {
    tone: 'warn',
    words:
      'Slack was not connected: our app was approved for a whole organisation, and it posts in one Slack workspace. Try again and choose that workspace.',
  },
  busy: { tone: 'warn', words: 'Slack was not connected: it did not answer. Try again in a few minutes.' },
  refused: {
    tone: 'warn',
    words: 'Slack was not connected: only the Owner and the Admins can connect it.',
  },
  failed: {
    tone: 'warn',
    words: 'Slack was not connected: something went wrong. Try again, and tell us if it happens twice.',
  },
  disconnected: { tone: 'info', words: 'Slack is disconnected. Alerts now go by email.' },
  // Ours is done; Slack's side of it is not.
  left: {
    tone: 'warn',
    words: `Slack is disconnected here, and alerts now go by email. Slack did not confirm that our access has ended: remove ${PRODUCT.name} from the apps of your Slack to make sure.`,
  },
});

export type SlackOutcome = keyof typeof SLACK_OUTCOMES;

export const slackOutcome = (value: unknown): SlackOutcome | null =>
  typeof value === 'string' && Object.hasOwn(SLACK_OUTCOMES, value) ? (value as SlackOutcome) : null;

/**
 * An outcome to show while it still holds: the address keeps it, also after somebody has connected or
 * disconnected Slack since.
 */
export function outcomeWords(outcome: SlackOutcome | null, connected: boolean): SlackOutcomeWords | null {
  if (outcome === null) return null;
  if (outcome === 'connected') return connected ? SLACK_OUTCOMES.connected : null;
  if (outcome === 'disconnected' || outcome === 'left') return connected ? null : SLACK_OUTCOMES[outcome];
  return SLACK_OUTCOMES[outcome];
}
