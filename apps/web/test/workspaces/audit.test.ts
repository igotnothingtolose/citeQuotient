import { describe, expect, it } from 'vitest';
import { OUR_TEAM, auditNames, describeAuditEntry, type AuditEntry } from '../../lib/workspaces/audit';

const names = new Map([
  ['u1', 'Priya Shah'],
  ['u2', 'Arjun Mehta'],
  ['c1', 'Corvana CRM'],
  // The page finds whose a report is, and names it by its client.
  ['r1', 'Corvana CRM'],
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
      entry('prompt.marked_branded', 'u2', 'p1', { text: 'Is Halvex One worth it?' }),
      'Arjun Mehta marked “Is Halvex One worth it?” as branded: it names the client, so it is reported apart',
    ],
    [
      entry('prompt.marked_not_branded', null, 'p1', { text: 'Is Halvex One worth it?' }),
      'The scheduler marked “Is Halvex One worth it?” as not branded: it counts toward the headline numbers',
    ],
    [
      entry('plan.prompts_fitted', null, 'w1', { plan: 'starter', paused: ['a', 'b', 'c'], made_weekly: [] }),
      'The prompts were fitted to the new plan: 3 prompts paused; the history is kept',
    ],
    [
      entry('plan.prompts_fitted', null, 'w1', {
        plan: 'starter',
        paused: ['a', 'b'],
        projects_paused: ['p'],
        made_weekly: [],
      }),
      'The prompts were fitted to the new plan: 2 prompts paused, and with them 1 project that had no others; the history is kept',
    ],
    [
      entry('plan.prompts_fitted', null, 'w1', { plan: 'starter', paused: ['a'], made_weekly: ['b', 'c'] }),
      'The prompts were fitted to the new plan: 1 prompt paused and 2 prompts moved to the weekly schedule; the history is kept',
    ],
    [
      entry('fix.created', 'u2', 'f1', { title: 'Get listed on “CRM tools”', type: 'get_listed' }),
      'Arjun Mehta added a fix: Get listed on “CRM tools”',
    ],
    [
      entry('fix.status_changed', 'u2', 'f1', { title: 'Add FAQ schema', from: 'in_progress', to: 'done' }),
      'Arjun Mehta moved a fix from In progress to Done: Add FAQ schema',
    ],
    [
      entry('fix.status_changed', 'u1', 'f1', {
        title: 'Add FAQ schema',
        from: 'done',
        to: 'won',
        evidence: true,
      }),
      'Priya Shah moved a fix from Done to Won: Add FAQ schema',
    ],
    [
      entry('fix.status_changed', 'u1', 'f1', {
        title: 'Add FAQ schema',
        from: 'done',
        to: 'won',
        evidence: false,
        note: 'The client confirmed the listing.',
      }),
      'Priya Shah moved a fix from Done to Won without before-and-after evidence: Add FAQ schema. Note: “The client confirmed the listing.”',
    ],
    [
      entry('page.marked_names_client', 'u2', 's1', { url: 'https://crmblog.example/top-10' }),
      'Arjun Mehta marked that https://crmblog.example/top-10 names the client',
    ],
    [
      entry('page.mark_removed', 'u2', 's1', { url: 'https://crmblog.example/top-10' }),
      'Arjun Mehta took back the mark that https://crmblog.example/top-10 names the client',
    ],
    [entry('view.link_issued', 'u2', 'c1'), 'Arjun Mehta created the client view link of Corvana CRM'],
    [
      entry('view.link_reissued', 'u2', 'c1'),
      'Arjun Mehta revoked the client view link of Corvana CRM and issued a new one',
    ],
    [
      entry('view.sections_changed', 'u2', 'c1', { sections: ['trend', 'prompts'] }),
      'Arjun Mehta chose what the client view of Corvana CRM shows: Weekly trend, Prompt table',
    ],
    [entry('view.passcode_set', 'u2', 'c1'), 'Arjun Mehta set a passcode on the client view of Corvana CRM'],
    [
      entry('view.passcode_removed', 'u2', 'c2'),
      'Arjun Mehta took the passcode off the client view of an archived client',
    ],
    [
      entry('report.schedule_changed', 'u2', 'c1', {
        kind: 'monthly',
        enabled: true,
        send_on: 'first_of_month',
        hold: true,
      }),
      'Arjun Mehta set the monthly report of Corvana CRM: 1st of each month, held for approval',
    ],
    [
      entry('report.schedule_changed', 'u2', 'c1', {
        kind: 'weekly',
        enabled: true,
        send_on: 'friday',
        hold: false,
      }),
      'Arjun Mehta set the weekly summary of Corvana CRM: Fridays, without approval',
    ],
    [
      entry('report.schedule_changed', 'u2', 'c1', {
        kind: 'weekly',
        enabled: false,
        send_on: 'friday',
        hold: false,
      }),
      'Arjun Mehta turned off the weekly summary of Corvana CRM',
    ],
    [
      entry('report.recipient_added', 'u2', 'c1', { email: 'meera@corvana.example' }),
      'Arjun Mehta added meera@corvana.example to the reports of Corvana CRM',
    ],
    [
      entry('report.recipient_removed', 'u2', 'c1', { email: 'meera@corvana.example' }),
      'Arjun Mehta took meera@corvana.example off the reports of Corvana CRM',
    ],
    [
      entry('report.recipient_resumed', 'u2', 'c1', { email: 'meera@corvana.example' }),
      'Arjun Mehta started sending the reports of Corvana CRM to meera@corvana.example again',
    ],
    [
      entry('report.requested', 'u2', 'r1', { kind: 'monthly', from: '2026-11-01' }),
      'Arjun Mehta asked for “November 2026 report” of Corvana CRM',
    ],
    [
      entry('report.approved', 'u2', 'r1', { kind: 'weekly', from: '2026-11-30' }),
      'Arjun Mehta approved “Weekly summary · week of 30 Nov” of Corvana CRM',
    ],
    [
      entry('report.discarded', 'u2', 'r9', { kind: 'monthly', from: '2026-11-01' }),
      'Arjun Mehta discarded the draft of “November 2026 report” of an archived client',
    ],
    [
      entry('report.commented', 'u2', 'r1', {
        kind: 'monthly',
        from: '2026-11-01',
        place: 'mention_rate',
        comment: 'Two checks ran late.',
      }),
      'Arjun Mehta commented on mention rate in “November 2026 report” of Corvana CRM: “Two checks ran late.”',
    ],
    [
      entry('report.commented', 'u2', 'r1', { kind: 'monthly', from: '2026-11-01', place: 'report' }),
      'Arjun Mehta took back the comment on the whole report in “November 2026 report” of Corvana CRM',
    ],
    [
      entry('report.sent_again', 'u2', 'r1', { kind: 'monthly', from: '2026-11-01', recipients: 1 }),
      'Arjun Mehta sent “November 2026 report” of Corvana CRM again, to 1 recipient',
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
    [entry('workspace.export_requested', 'u1', null), 'Priya Shah asked for a copy of the workspace’s data'],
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

describe('alerts and their Slack app in the log (step 14; SP-30, F7-07)', () => {
  it.each([
    [
      entry('alerts.rule_changed', 'u1', 'c1', { rule: 'wrong_fact', on: false }),
      'Priya Shah turned off “Wrong fact” alerts for Corvana CRM',
    ],
    [
      entry('alerts.rule_changed', 'u1', 'c1', { rule: 'sov_drop', on: true }),
      'Priya Shah turned on “Share-of-voice drop” alerts for Corvana CRM',
    ],
    [
      entry('alerts.quiet_hours_changed', 'u1', 'c1', { from: 21 }),
      'Priya Shah set quiet hours for the alerts of Corvana CRM, from 21:00',
    ],
    [
      entry('alerts.quiet_hours_changed', 'u1', 'c1', { from: null }),
      'Priya Shah turned off quiet hours for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.recipient_added', 'u1', 'c1', { user_id: 'u2' }),
      'Priya Shah put Arjun Mehta on the list for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.recipient_added', 'u2', 'c1', { user_id: 'u2' }),
      'Arjun Mehta joined the list for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.recipient_removed', 'u1', 'c1', { user_id: 'gone' }),
      'Priya Shah took someone no longer here off the list for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.recipient_removed', 'u2', 'c1', { user_id: 'u2' }),
      'Arjun Mehta left the list for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.channel_changed', 'u1', 'c1', { channel: 'client-corvana' }),
      'Priya Shah chose Slack #client-corvana for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.channel_changed', 'u1', 'c1', { channel: null }),
      'Priya Shah turned off Slack for the alerts of Corvana CRM',
    ],
    [
      entry('alerts.muted', 'u1', 'c1', { until: '2027-01-01T09:00:00Z' }),
      'Priya Shah muted the alerts of Corvana CRM until 1 Jan 2027',
    ],
    [entry('alerts.unmuted', 'u1', 'c1'), 'Priya Shah ended the mute on the alerts of Corvana CRM'],
    [entry('slack.connected', 'u1', 'w1', { team: 'Northlight' }), 'Priya Shah connected Slack: Northlight'],
    [entry('billing_details.saved', 'u1', 'w1', { gstin: true }), 'Priya Shah saved the billing details'],
    [
      entry('billing_details.gstin_checked', 'founder', 'w1', { status: 'active' }),
      'The CiteQuotient team looked the GSTIN up on the GST portal: it is active',
    ],
    [
      entry('billing_details.gstin_checked', 'founder', 'w1', { status: 'inactive' }),
      'The CiteQuotient team looked the GSTIN up on the GST portal: it is not active',
    ],
    [
      entry('subscription.currency_set', 'founder', 'w1', { currency: 'USD' }),
      'The CiteQuotient team set the currency of its plans to USD',
    ],
    [
      entry('subscription.change_scheduled', 'u1', 'w1', {
        plan: 'starter',
        plan_name: 'Agency Starter',
        interval: 'month',
        on: '2026-12-20T18:30:00Z',
      }),
      'Priya Shah chose the Agency Starter plan from 21 Dec 2026',
    ],
    [
      entry('subscription.change_scheduled', 'u1', 'w1', {
        plan: 'starter',
        plan_name: 'Agency Starter',
        interval: 'year',
        on: '2026-12-20T18:30:00Z',
      }),
      'Priya Shah chose the Agency Starter plan from 21 Dec 2026, paid by the year',
    ],
    [
      entry('subscription.change_dropped', 'u1', 'w1', { plan: 'growth', plan_name: 'Agency Growth' }),
      'Priya Shah chose to stay on the Agency Growth plan',
    ],
    [
      entry('subscription.cancelled', 'u1', 'w1', { access_until: '2026-12-20T18:30:00Z', reason: null }),
      'Priya Shah cancelled the plan; its last day is 20 Dec 2026',
    ],
    [entry('subscription.kept', 'u1', 'w1'), 'Priya Shah kept the plan after cancelling it'],
    [
      entry('subscription.started', 'u1', 'w1', { plan_name: 'Agency Starter', interval: 'month' }),
      'Priya Shah started the Agency Starter plan',
    ],
    [
      entry('subscription.upgraded', 'u1', 'w1', { plan_name: 'Agency Growth', interval: 'year' }),
      'Priya Shah upgraded to the Agency Growth plan, paid by the year',
    ],
    [
      entry('subscription.renewed', null, 'w1', {
        plan_name: 'Agency Starter',
        until: '2027-01-20T18:30:00Z',
      }),
      'Renewal of the Agency Starter plan, paid until 20 Jan 2027',
    ],
    [
      entry('subscription.renewed', 'u1', 'w1', {
        plan_name: 'Agency Growth',
        until: '2027-01-20T18:30:00Z',
      }),
      'Priya Shah renewed the Agency Growth plan, paid until 20 Jan 2027',
    ],
    [
      entry('subscription.changed', null, 'w1', { plan_name: 'Agency Starter', interval: 'month' }),
      'The workspace moved to the Agency Starter plan at its renewal',
    ],
    [entry('subscription.method_changed', 'u1', 'w1'), 'Priya Shah changed how the renewals are paid'],
    [
      entry('subscription.payment_failed', null, 'w1', { plan_name: 'Agency Starter' }),
      'The renewal of the Agency Starter plan was not paid',
    ],
    [
      entry('invoice.issued', null, 'w1', { number: 'INV/2026-27/0142' }),
      'Invoice INV/2026-27/0142 was issued',
    ],
    [
      entry('payment.refunded', 'founder', 'w1', { invoice: 'INV/2026-27/0142' }),
      'The CiteQuotient team gave back money paid on invoice INV/2026-27/0142',
    ],
    [entry('payment.refunded', null, 'w1', {}), 'The CiteQuotient team gave back a payment'],
    [
      entry('credit_note.issued', null, 'w1', { number: 'CN/2026-27/0003', invoice: 'INV/2026-27/0142' }),
      'Credit note CN/2026-27/0003 was issued for invoice INV/2026-27/0142',
    ],
    [
      entry('subscription.cancelled', 'founder', 'w1', {
        access_until: '2026-12-20T18:30:00Z',
        refunded: true,
      }),
      'The CiteQuotient team cancelled the plan; its last day is 20 Dec 2026',
    ],
    [
      entry('subscription.paused', null, 'w1', { plan_name: 'Agency Starter' }),
      'Tracking paused: the renewal of the Agency Starter plan was still not paid',
    ],
    [
      entry('subscription.ended', null, 'w1', { plan_name: 'Agency Starter' }),
      'The workspace’s time on the Agency Starter plan ended',
    ],
    [
      entry('subscription.founding_ends', null, 'w1', {
        plan_name: 'Agency Starter',
        on: '2028-12-20T18:30:00.000Z',
      }),
      'The founding price of the Agency Starter plan ends: the list price counts from 21 Dec 2028',
    ],
    [
      entry('slack.disconnected', 'u1', 'w1', { team: null }),
      'Priya Shah disconnected Slack: a workspace without a name',
    ],
  ])('%#: %s', (row, words) => {
    expect(describeAuditEntry(row, names)).toBe(words);
  });
});

describe('the founders’ changes from /admin in the log (step 07 section 4.6)', () => {
  const founder = 'f1';
  const pilot = [
    entry('member.added', founder, 'u1', { role: 'owner' }),
    entry('pilot.created', founder, 'w1', {
      name: 'Northlight Digital',
      plan: 'pilot',
      plan_name: 'Pilot',
      ends_at: '2027-01-15T09:00:00Z',
    }),
  ];

  it('reads as our team, never as a stranger, in a pilot set up for its Owner', () => {
    const told = auditNames(pilot, names);
    expect(pilot.map((row) => describeAuditEntry(row, told))).toEqual([
      `${OUR_TEAM} added Priya Shah as Owner`,
      `${OUR_TEAM} set up the workspace on the Pilot plan, ending 15 Jan 2027`,
    ]);
    // Without one of our changes in the log, an unknown author stays unknown.
    expect(auditNames([pilot[0]!], names).has(founder)).toBe(false);
  });

  it.each([
    [
      entry('plan.set_by_founders', founder, 'w1', {
        from: 'pilot',
        plan: 'starter',
        plan_name: 'Agency Starter',
        ends_at: null,
        custom_limits: null,
      }),
      `${OUR_TEAM} moved the workspace to the Agency Starter plan`,
    ],
    [
      entry('plan.set_by_founders', founder, 'w1', {
        plan: 'scale',
        plan_name: 'Agency Scale',
        custom_limits: { prompts: 1200 },
      }),
      `${OUR_TEAM} moved the workspace to the Agency Scale plan, with its own limits`,
    ],
    [
      entry('plan.set_by_founders', founder, 'w1', {
        plan: 'trial',
        plan_name: '14-day trial',
        ends_at: '2026-12-30T09:00:00Z',
      }),
      `${OUR_TEAM} moved the workspace to the 14-day trial, ending 30 Dec 2026`,
    ],
    [
      entry('plan.extended', founder, 'w1', {
        plan: 'trial',
        plan_name: '14-day trial',
        from: '2026-12-30T09:00:00Z',
        ends_at: '2027-01-13T09:00:00Z',
        days: 14,
      }),
      `${OUR_TEAM} extended the 14-day trial to 13 Jan 2027`,
    ],
  ])('%#: %s', (row, words) => {
    expect(describeAuditEntry(row, names)).toBe(words);
  });
});
