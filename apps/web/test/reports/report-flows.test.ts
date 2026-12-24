import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAUSE_WORDS } from '../../lib/reports/archive';
import {
  addRecipient,
  approveReport,
  commentReport,
  discardReport,
  printReportAgain,
  removeRecipient,
  requestReport,
  resendReport,
  resumeRecipient,
  setSchedule,
  updateRecipient,
} from '../../lib/reports/flows';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb, filterValue, type FakeDb } from '../workspaces/fake-db';
import { REPORT } from './rows';

/* What a person changes on the Reports page (step 13 sections 4.3 and 4.5; F6-06, F6-11, F6-14). */

const PROJECT = '6f1c2a3b-0000-4000-8000-0000000000c1';
const RECIPIENT = '6f1c2a3b-0000-4000-8000-0000000000f1';
const NOW = new Date('2026-12-01T03:00:00Z');

let db: FakeDb;
const refuse = (name: string, hint: string) =>
  db.onRpc(name, { data: null, error: { code: '22023', hint, message: 'refused' } });

beforeEach(() => {
  db = fakeDb();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('the schedule', () => {
  it('is set as a whole, and a refusal says why', async () => {
    const schedule = { kind: 'weekly', enabled: true, sendOn: 'friday', hold: false };
    expect(await setSchedule(db.client, PROJECT, schedule)).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      {
        name: 'set_report_schedule',
        args: {
          p_project_id: PROJECT,
          p_kind: 'weekly',
          p_enabled: true,
          p_send_on: 'friday',
          p_hold: false,
        },
      },
    ]);
    refuse('set_report_schedule', 'no_reports');
    expect(await setSchedule(db.client, PROJECT, schedule)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.noReports,
    });
  });
});

describe('the recipients', () => {
  it('are added by a tidy address, on the clock of the project’s market', async () => {
    db.onRpc('add_report_recipient', { data: RECIPIENT, error: null });
    db.on('report_recipients', 'select', { data: { paused: null }, error: null });
    const added = await addRecipient(db.client, PROJECT, {
      email: '  Meera@Corvana.example ',
      timeZone: 'Asia/Kolkata',
    });
    expect(added).toEqual({ ok: true, notice: 'Recipient added.' });
    expect(db.rpcCalls[0]?.args).toEqual({
      p_project_id: PROJECT,
      p_email: 'meera@corvana.example',
      p_time_zone: 'Asia/Kolkata',
    });
    const [read] = db.queriesOn('report_recipients', 'select');
    expect(filterValue(read!, 'eq', 'id')).toBe(RECIPIENT);
  });

  it('come in paused when they bounced or unsubscribed before, which is said at once (F6-14)', async () => {
    db.onRpc('add_report_recipient', { data: RECIPIENT, error: null });
    const add = () => addRecipient(db.client, PROJECT, { email: 'a@b.example', timeZone: 'Asia/Kolkata' });
    db.on('report_recipients', 'select', { data: { paused: 'bounced' }, error: null });
    expect(await add()).toEqual({
      ok: true,
      notice: 'Added, but paused. Emails to this address came back, so none are sent to it.',
    });
    db.on('report_recipients', 'select', { data: { paused: 'unsubscribed' }, error: null });
    expect(await add()).toEqual({
      ok: true,
      notice: `Added, but paused. ${PAUSE_WORDS.unsubscribed.text}`,
    });
    // Added all the same when that cannot be read just now.
    db.on('report_recipients', 'select', { data: null, error: { message: 'down' } });
    expect(await add()).toEqual({ ok: true, notice: 'Recipient added.' });
  });

  it('need an address, and one the project does not have yet', async () => {
    const add = (email: unknown) => addRecipient(db.client, PROJECT, { email, timeZone: 'Asia/Kolkata' });
    for (const email of ['', 'meera', 'meera@corvana', 'a b@c.example', null])
      expect(await add(email)).toEqual({ ok: false, error: WORKSPACE_MESSAGES.recipientEmail });
    expect(db.rpcCalls).toHaveLength(0);
    refuse('add_report_recipient', 'recipient_exists');
    expect(await add('a@b.example')).toEqual({ ok: false, error: WORKSPACE_MESSAGES.recipientExists });
  });

  it('are changed, taken off and tried again, by an id the page sent', async () => {
    const typed = { name: '  Meera   Kulkarni ', note: ' ', timeZone: 'Asia/Singapore' };
    expect(await updateRecipient(db.client, RECIPIENT, typed)).toEqual({ ok: true });
    expect(await removeRecipient(db.client, RECIPIENT)).toEqual({ ok: true });
    expect(await resumeRecipient(db.client, RECIPIENT)).toEqual({ ok: true });
    expect(db.rpcCalls).toEqual([
      {
        name: 'update_report_recipient',
        args: {
          p_recipient_id: RECIPIENT,
          p_name: 'Meera Kulkarni',
          p_note: null,
          p_time_zone: 'Asia/Singapore',
        },
      },
      { name: 'remove_report_recipient', args: { p_recipient_id: RECIPIENT } },
      { name: 'resume_report_recipient', args: { p_recipient_id: RECIPIENT } },
    ]);
    refuse('resume_report_recipient', 'recipient_paused');
    expect(await resumeRecipient(db.client, RECIPIENT)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.recipientPaused,
    });
    const gone = { ok: false, error: WORKSPACE_MESSAGES.recipientGone };
    expect(await updateRecipient(db.client, 'x', typed)).toEqual(gone);
    expect(await removeRecipient(db.client, undefined)).toEqual(gone);
    expect(await resumeRecipient(db.client, '')).toEqual(gone);
    // A colleague was first: the row has gone, and the database says "not yours" of what is not there.
    for (const name of [
      'update_report_recipient',
      'remove_report_recipient',
      'resume_report_recipient',
    ] as const)
      refuse(name, 'not_member');
    expect(await updateRecipient(db.client, RECIPIENT, typed)).toEqual(gone);
    expect(await removeRecipient(db.client, RECIPIENT)).toEqual(gone);
    expect(await resumeRecipient(db.client, RECIPIENT)).toEqual(gone);
  });
});

describe('a report', () => {
  it('is asked for by the first day of its month or week', async () => {
    expect(await requestReport(db.client, PROJECT, 'monthly:2026-11-01')).toEqual({ ok: true });
    expect(db.rpcCalls[0]).toEqual({
      name: 'request_report',
      args: { p_project_id: PROJECT, p_kind: 'monthly', p_from: '2026-11-01' },
    });
    expect(await requestReport(db.client, PROJECT, 'monthly:2026-11-02')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportPeriod,
    });
    refuse('request_report', 'project_paused');
    expect(await requestReport(db.client, PROJECT, 'weekly:2026-11-23')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectPaused,
    });
  });

  it('is approved in the sender’s name, at once or for its readers’ 9:00', async () => {
    db.on('client_reports', 'select', { data: { sender: 'Northlight Digital' }, error: null });
    const due = (...times: string[]) =>
      db.on('report_deliveries', 'select', { data: times.map((due_at) => ({ due_at })), error: null });
    due('2026-12-01T03:30:00Z', '2026-12-01T09:00:00Z');
    expect(await approveReport(db.client, REPORT, NOW)).toEqual({
      ok: true,
      notice: 'Approved. It goes to 2 recipients as Northlight Digital, at 9:00 on their own clock.',
    });
    due(NOW.toISOString());
    expect(await approveReport(db.client, REPORT, NOW)).toEqual({
      ok: true,
      notice: 'Approved. It is on its way to 1 recipient as Northlight Digital.',
    });
    due();
    expect(await approveReport(db.client, REPORT, NOW)).toEqual({
      ok: true,
      notice: 'Approved. Nobody on the list gets reports, so nothing was emailed. Its link works now.',
    });
    expect(db.rpcCalls[0]).toEqual({ name: 'approve_report', args: { p_report_id: REPORT } });
    const [emails] = db.queriesOn('report_deliveries', 'select');
    expect(filterValue(emails!, 'eq', 'report_id')).toBe(REPORT);
    expect(filterValue(emails!, 'eq', 'state')).toBe('due');
  });

  it('stays approved when what follows cannot be read, and says why it was not', async () => {
    db.on('report_deliveries', 'select', { data: null, error: { message: 'down' } });
    expect(await approveReport(db.client, REPORT, NOW)).toEqual({ ok: true, notice: 'Approved.' });
    refuse('approve_report', 'report_not_ready');
    expect(await approveReport(db.client, REPORT, NOW)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportNotReady,
    });
  });

  it('is sent again to the list as it is now, which counts on (F6-11)', async () => {
    db.onRpc('resend_report', { data: 3, error: null });
    expect(await resendReport(db.client, REPORT)).toEqual({
      ok: true,
      notice: 'On its way again to 3 recipients. Opens and link views keep counting.',
    });
    refuse('resend_report', 'no_recipients');
    expect(await resendReport(db.client, REPORT)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.noRecipients,
    });
  });

  it('is discarded, or its PDF printed again', async () => {
    expect(await discardReport(db.client, REPORT)).toEqual({ ok: true });
    expect(await printReportAgain(db.client, REPORT)).toEqual({ ok: true });
    expect(db.rpcCalls.map(({ name }) => name)).toEqual(['discard_report', 'request_report_pdf']);
    refuse('discard_report', 'report_sent');
    expect(await discardReport(db.client, REPORT)).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportSent,
    });
  });

  it('takes a comment beside one of its numbers, and gives it back when it is emptied', async () => {
    expect(await commentReport(db.client, REPORT, 'mention_rate', ' Two checks\n ran late. ')).toEqual({
      ok: true,
      notice: 'Comment saved. It shows wherever the report does.',
    });
    expect(await commentReport(db.client, REPORT, 'report', '  ')).toEqual({
      ok: true,
      notice: 'Comment taken away.',
    });
    expect(db.rpcCalls.map(({ args }) => args)).toEqual([
      { p_report_id: REPORT, p_place: 'mention_rate', p_comment: 'Two checks ran late.' },
      { p_report_id: REPORT, p_place: 'report', p_comment: null },
    ]);
    expect(await commentReport(db.client, REPORT, 'headline', 'x')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportPlace,
    });
    expect(await commentReport(db.client, REPORT, 'report', 'x'.repeat(401))).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.reportComment,
    });
    expect(db.rpcCalls).toHaveLength(2);
  });

  it('needs an id of a report before anything is asked', async () => {
    const refused = { ok: false, error: WORKSPACE_MESSAGES.reportNotReady };
    expect(await approveReport(db.client, 'x', NOW)).toEqual(refused);
    expect(await discardReport(db.client, null)).toEqual(refused);
    expect(await resendReport(db.client, '')).toEqual(refused);
    expect(await printReportAgain(db.client, undefined)).toEqual(refused);
    expect(await commentReport(db.client, 'x', 'report', 'y')).toEqual(refused);
    expect(await requestReport(db.client, 'x', 'monthly:2026-11-01')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.projectNotFound,
    });
    expect(db.rpcCalls).toHaveLength(0);
  });
});
