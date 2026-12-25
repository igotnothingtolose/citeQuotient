import { alertLine, alertWords, readFinding } from '@cq/alerts';
import { SAMPLE_ALERTS, SAMPLE_CLIENT } from '@cq/alerts/sample';
import { describe, expect, it } from 'vitest';
import {
  alertSmokeDone,
  alertSmokeProgress,
  alertSmokeReport,
  samplesFor,
  type AlertSmokeMessage,
  type AlertSmokeStatus,
} from '../src/smoke/alerts';

const NOW = new Date('2026-12-30T09:00:00Z');
const project = { workspaceId: 'w-1', projectId: 'p-1', rivalId: 'b-2', factId: 'f-1' };

const message = (over: Partial<AlertSmokeMessage> = {}): AlertSmokeMessage => ({
  channel: 'email',
  to: 'founder@example.com',
  alerts: 3,
  state: 'due',
  dueAt: NOW,
  sentAt: null,
  failure: null,
  slackFailure: null,
  ...over,
});
const status = (
  messages: readonly AlertSmokeMessage[],
  over: Partial<AlertSmokeStatus> = {},
): AlertSmokeStatus => ({ at: NOW, messages, mutedUntil: null, slack: true, ...over });

describe('the samples of `pnpm alerts:smoke`', () => {
  it('say what the requirements’ samples say, of this week and of the client they are filed for', () => {
    const filed = samplesFor(project, NOW);
    const place = { workspace: project.workspaceId, project: { id: project.projectId, name: SAMPLE_CLIENT } };
    const read = filed.map(({ rule, key, facts }) => readFinding(rule, key, facts)!);
    expect(read.map((finding) => alertLine(alertWords(finding, place)))).toEqual(
      Object.values(SAMPLE_ALERTS).map((finding) => alertLine(alertWords(finding, place))),
    );
    expect(read.map(({ facts }) => [facts.on, facts.week])).toEqual(
      Array.from({ length: 3 }, () => ['2026-12-30', '2026-12-28']),
    );
    expect(filed.map(({ facts }) => facts)).toMatchObject([
      { gained: { brand_id: 'b-2', name: 'PipeLoop' } },
      { link_id: null },
      { sheet: [{ id: 'f-1' }] },
    ]);
  });
});

describe('what the founders read', () => {
  it('waits for what can go now, and not for what quiet hours hold', () => {
    const held = message({ dueAt: new Date('2026-12-31T03:30:00Z') });
    expect(alertSmokeDone(status([message()]))).toBe(false);
    expect(alertSmokeDone(status([held, message({ state: 'sent', sentAt: NOW })]))).toBe(true);
    expect(alertSmokeDone(status([]))).toBe(true);
    expect(alertSmokeProgress(status([message({ channel: 'slack', to: 'client-alerts' }), message()]))).toBe(
      'Slack #client-alerts: on its way. Email to founder@example.com: on its way.',
    );
    expect(alertSmokeProgress(status([]))).toBe('Nobody is told.');
  });

  it('says what did not go, why, and what to do about it', () => {
    const failed = message({ state: 'failed', failure: 'this deployment has no email service set up yet' });
    expect(alertSmokeReport(status([failed], { slack: false }), project)).toEqual([
      '  Email to founder@example.com: 3 alerts in one message, not sent: this deployment has no email service set up yet.',
      'Corvana CRM has no Slack channel yet. Open /w/w-1/alerts?tab=rules&project=p-1 in the web app, connect ' +
        'Slack, pick one, and run this again.',
    ]);
    expect(alertSmokeReport(status([message()]), project)).toEqual([
      '  Email to founder@example.com: 3 alerts in one message, on its way.',
      'Not everything has gone yet: is the worker running?',
    ]);
    expect(alertSmokeReport(status([]), project)).toEqual([
      '  Nobody is on its list and it has no Slack channel: they wait in its inbox.',
    ]);
  });
});
