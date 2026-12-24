import type { EngineChangedFacts } from '@cq/alerts';
import { SAMPLE_ALERTS } from '@cq/alerts/sample';
import type { InboxAlert, Notice } from '../../lib/alerts/reads';

/* Rows of an agency's alerts, as the Data API gives them: F7's three samples, found on 3 December. */

export const W = '6f1c2a3b-0000-4000-8000-000000000001';
export const CORVANA = '6f1c2a3b-0000-4000-8000-0000000000c1';
export const HALVORA = '6f1c2a3b-0000-4000-8000-0000000000c2';
export const PRIYA = '6f1c2a3b-0000-4000-8000-0000000000a1';
export const SANA = '6f1c2a3b-0000-4000-8000-0000000000a2';
export const ARJUN = '6f1c2a3b-0000-4000-8000-0000000000a3';

export const DROP: InboxAlert = {
  id: '6f1c2a3b-0000-4000-8000-0000000000e1',
  project_id: CORVANA,
  rule: 'sov_drop',
  key: SAMPLE_ALERTS.sov_drop.key,
  facts: { ...SAMPLE_ALERTS.sov_drop.facts },
  opened_at: '2026-12-03T08:40:00Z',
  seen_on: '2026-12-03',
  told_on: '2026-12-03',
  closed_at: null,
  closing: null,
  closed_by: null,
};

export const LEDGERLY: InboxAlert = {
  ...DROP,
  id: '6f1c2a3b-0000-4000-8000-0000000000e2',
  rule: 'new_rival',
  key: SAMPLE_ALERTS.new_rival.key,
  facts: { ...SAMPLE_ALERTS.new_rival.facts },
};

export const OLD_PRICE: InboxAlert = {
  ...DROP,
  id: '6f1c2a3b-0000-4000-8000-0000000000e3',
  rule: 'wrong_fact',
  key: SAMPLE_ALERTS.wrong_fact.key,
  facts: { ...SAMPLE_ALERTS.wrong_fact.facts },
};

const changed: EngineChangedFacts = {
  on: '2026-11-19',
  week: '2026-11-16',
  cadence: 'weekly',
  engine: 'gemini',
  model: null,
  moved: 'down',
  projects: [
    { id: CORVANA, name: 'Corvana CRM' },
    { id: HALVORA, name: 'Halvora Skincare' },
  ],
};
export const GEMINI_CHANGED: InboxAlert = {
  ...DROP,
  id: '6f1c2a3b-0000-4000-8000-0000000000e4',
  project_id: null,
  rule: 'engine_changed',
  key: 'engine_changed:gemini',
  facts: { ...changed },
  opened_at: '2026-11-19T06:35:00Z',
  seen_on: '2026-11-19',
  told_on: '2026-11-19',
  closed_at: '2026-11-19T06:35:00Z',
  closing: 'note',
};

export const SENT: Notice = {
  alert_id: DROP.id,
  told_on: '2026-12-03',
  told: 'new',
  channel: 'email',
  user_id: PRIYA,
  slack_channel_name: null,
  slack_failure: null,
  due_at: '2026-12-03T08:41:00Z',
  state: 'sent',
  failure: null,
};
export const TO_SLACK: Notice = {
  ...SENT,
  channel: 'slack',
  user_id: null,
  slack_channel_name: 'client-corvana',
};
