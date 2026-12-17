import { describe, expect, it } from 'vitest';
import { describeAuditEntry, type AuditEntry } from '../../lib/workspaces/audit';

const names = new Map([
  ['u1', 'Priya Shah'],
  ['u2', 'Arjun Mehta'],
]);

function entry(
  action: string,
  actor: string | null,
  entityId: string | null,
  details: Record<string, unknown> = {},
): AuditEntry {
  return { id: 1, actor_id: actor, action, entity_id: entityId, details, created_at: '2026-12-15T09:00:00Z' };
}

describe('the audit log in words (SP-32)', () => {
  it.each([
    [entry('workspace.created', 'u1', null), 'Priya Shah created the workspace'],
    [entry('member.added', 'u1', 'u1', { role: 'owner' }), 'Priya Shah joined as Owner'],
    [entry('member.added', 'u1', 'u2', { role: 'admin' }), 'Priya Shah added Arjun Mehta as Admin'],
    [
      entry('member.role_changed', 'u1', 'u2', { from: 'member', to: 'admin' }),
      'Priya Shah changed Arjun Mehta’s role from Member to Admin',
    ],
    [entry('member.removed', 'u1', 'u3'), 'Priya Shah removed someone no longer here'],
    [entry('member.removed', 'u2', 'u2'), 'Arjun Mehta left the workspace'],
    [
      entry('invite.sent', 'u2', 'i1', { email: 'kabir@x.io', role: 'member' }),
      'Arjun Mehta invited kabir@x.io as Member',
    ],
    [
      entry('invite.resent', 'u2', 'i1', { email: 'kabir@x.io' }),
      'Arjun Mehta sent a new invite link to kabir@x.io',
    ],
    [
      entry('invite.accepted', 'u9', 'i1', { email: 'kabir@x.io' }),
      'Someone no longer here accepted the invite sent to kabir@x.io',
    ],
    [
      entry('invite.cancelled', 'u1', 'i1', { email: 'kabir@x.io' }),
      'Priya Shah cancelled the invite to kabir@x.io',
    ],
    [
      entry('workspace.deletion_requested', 'u1', null, { scheduled_for: '2027-01-14T10:00:00Z' }),
      'Priya Shah asked to delete the workspace on 14 Jan 2027',
    ],
    [entry('workspace.deletion_cancelled', 'u1', null), 'Priya Shah cancelled the workspace’s deletion'],
    [
      entry('plan.chosen', 'u1', 'w1', {
        plan: 'trial',
        plan_name: '14-day trial',
        ends_at: '2026-12-30T09:00:00.123456+00:00',
      }),
      'Priya Shah started the 14-day trial, ending 30 Dec 2026',
    ],
    [
      entry('plan.chosen', 'u1', 'w1', { plan: 'free', plan_name: 'Free', ends_at: null }),
      'Priya Shah chose the Free plan',
    ],
    [entry('billing.changed', null, null), 'The system: billing.changed'],
  ])('%#: %s', (row, words) => {
    expect(describeAuditEntry(row, names)).toBe(words);
  });
});
