import { composeMessage, readFinding, type AlertMessage } from '@cq/alerts';
import { SAMPLE_ALERTS, SAMPLE_CLIENT } from '@cq/alerts/sample';
import type { InboxAlert } from './reads';

/*
 * The message preview (step 14; F7-06): the workspace's latest alert as Slack and email tell it, or the
 * requirements' sample until there is one. The words are the messages' own.
 */

export interface MessagePreview {
  /** False for the sample. */
  readonly own: boolean;
  readonly message: AlertMessage;
}

export function messagePreview(
  latest: InboxAlert | null,
  workspace: { readonly id: string; readonly agency: boolean },
  names: ReadonlyMap<string, string>,
): MessagePreview {
  const finding = latest && readFinding(latest.rule, latest.key, latest.facts);
  const compose = (alert: Parameters<typeof composeMessage>[0]['alerts'][number]): AlertMessage =>
    composeMessage({ workspace: workspace.id, alerts: [alert], clients: workspace.agency });
  if (latest === null || finding === null)
    return {
      own: false,
      message: compose({
        project: { id: 'sample', name: SAMPLE_CLIENT },
        finding: SAMPLE_ALERTS.sov_drop,
        told: 'new',
      }),
    };
  const { project_id } = latest;
  return {
    own: true,
    message: compose({
      project: project_id === null ? null : { id: project_id, name: names.get(project_id) ?? '' },
      finding,
      told: 'new',
    }),
  };
}
