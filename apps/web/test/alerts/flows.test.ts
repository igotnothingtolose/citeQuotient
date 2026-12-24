import { describe, expect, it } from 'vitest';
import {
  setChannel,
  setMuted,
  setMyTimeZone,
  setQuietHours,
  setRecipient,
  setRule,
} from '../../lib/alerts/flows';
import { WORKSPACE_MESSAGES } from '../../lib/workspaces/messages';
import { fakeDb } from '../workspaces/fake-db';
import { CORVANA, SANA, W } from './rows';

/*
 * What a person changes about a project's alerts (step 14; F7-05, F7-07). The database decides who may
 * (packages/db/test/alerts.int.test.ts); these check what it is asked, and how its refusals read.
 */

const refusal = (hint: string) => ({ data: null, error: { code: '42501', hint, message: hint } });

describe('the settings of a project’s alerts', () => {
  it('asks the database for each change, and says what it means', async () => {
    const db = fakeDb();
    expect(await setRule(db.client, CORVANA, { rule: 'sov_drop', on: false })).toEqual({
      ok: true,
      notice: 'Rule off. Its open alerts are closed.',
    });
    expect(await setRule(db.client, CORVANA, { rule: 'wrong_fact', on: true })).toEqual({
      ok: true,
      notice: 'Rule on, from the next check.',
    });
    expect(await setQuietHours(db.client, CORVANA, '22')).toMatchObject({ ok: true });
    expect(await setQuietHours(db.client, CORVANA, '')).toEqual({ ok: true, notice: 'Quiet hours off.' });
    expect(await setRecipient(db.client, CORVANA, { userId: SANA, on: true })).toMatchObject({ ok: true });
    expect(await setChannel(db.client, CORVANA, { id: 'C0CORV', name: 'client-corvana' })).toEqual({
      ok: true,
      notice: 'Alerts go to #client-corvana from now on.',
    });
    expect(await setChannel(db.client, CORVANA, { id: '', name: '' })).toEqual({
      ok: true,
      notice: 'Slack off. Alerts go by email only.',
    });
    expect(await setMuted(db.client, CORVANA, true)).toEqual({
      ok: true,
      notice: 'Project muted for 7 days. Its alerts wait in the inbox.',
    });
    expect(await setMuted(db.client, CORVANA, false)).toMatchObject({ ok: true });
    expect(await setMyTimeZone(db.client, W, 'Asia/Kolkata')).toMatchObject({ ok: true });
    expect(db.rpcCalls).toEqual([
      { name: 'set_alert_rule', args: { p_project_id: CORVANA, p_rule: 'sov_drop', p_on: false } },
      { name: 'set_alert_rule', args: { p_project_id: CORVANA, p_rule: 'wrong_fact', p_on: true } },
      { name: 'set_alert_quiet_hours', args: { p_project_id: CORVANA, p_from: 22 } },
      { name: 'set_alert_quiet_hours', args: { p_project_id: CORVANA, p_from: null } },
      { name: 'set_alert_recipient', args: { p_project_id: CORVANA, p_user_id: SANA, p_on: true } },
      {
        name: 'set_alert_channel',
        args: { p_project_id: CORVANA, p_channel_id: 'C0CORV', p_channel_name: 'client-corvana' },
      },
      {
        name: 'set_alert_channel',
        args: { p_project_id: CORVANA, p_channel_id: null, p_channel_name: null },
      },
      { name: 'mute_alerts', args: { p_project_id: CORVANA, p_on: true } },
      { name: 'mute_alerts', args: { p_project_id: CORVANA, p_on: false } },
      { name: 'set_alert_time_zone', args: { p_workspace_id: W, p_time_zone: 'Asia/Kolkata' } },
    ]);
  });

  it('asks for nothing with an input that makes no sense', async () => {
    const db = fakeDb();
    const results = await Promise.all([
      setRule(db.client, 'corvana', { rule: 'sov_drop', on: true }),
      setRule(db.client, CORVANA, { rule: 'engine_changed', on: true }),
      setQuietHours(db.client, CORVANA, '21:30'),
      setRecipient(db.client, CORVANA, { userId: 'sana@example.com', on: true }),
      setMuted(db.client, null, true),
    ]);
    expect(results).toEqual([
      { ok: false, error: WORKSPACE_MESSAGES.projectNotFound },
      { ok: false, error: WORKSPACE_MESSAGES.alertRule },
      { ok: false, error: WORKSPACE_MESSAGES.quietHours },
      { ok: false, error: WORKSPACE_MESSAGES.alertRecipient },
      { ok: false, error: WORKSPACE_MESSAGES.projectNotFound },
    ]);
    expect(db.rpcCalls).toEqual([]);
  });

  it('says in words why the database refused', async () => {
    const db = fakeDb();
    db.onRpc('set_alert_rule', refusal('not_admin'));
    db.onRpc('set_alert_recipient', refusal('alert_recipients_full'));
    db.onRpc('set_alert_time_zone', refusal('time_zone'));
    expect(await setRule(db.client, CORVANA, { rule: 'sov_drop', on: false })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.notAdmin,
    });
    expect(await setRecipient(db.client, CORVANA, { userId: SANA, on: true })).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.alertRecipientsFull,
    });
    expect(await setMyTimeZone(db.client, W, 'Mars/Olympus')).toEqual({
      ok: false,
      error: WORKSPACE_MESSAGES.timeZone,
    });
  });
});
