import { ALERTS_ON_FLAG } from '@cq/core';
import { describe, expect, it } from 'vitest';
import { fetchAlertSwitch, setClientAlerts } from '../../lib/admin/alerts';
import { ADMIN_MESSAGES } from '../../lib/admin/ops';
import { fakeDb, filterValue } from '../workspaces/fake-db';

/* The founders' switch for client alerts (step 14 section 7; S14-20). */

describe('the switch for client alerts', () => {
  it('is off without its flag, and on since the flag says', async () => {
    const db = fakeDb();
    expect(await fetchAlertSwitch(db.client)).toBeNull();
    const [asked] = db.queriesOn('ops_flags');
    expect(filterValue(asked!, 'eq', 'key')).toBe(ALERTS_ON_FLAG);
    const at = (value: unknown) => {
      db.on('ops_flags', 'select', { data: { value, updated_at: '2026-12-28T09:30:01Z' }, error: null });
      return fetchAlertSwitch(db.client);
    };
    expect(await at({ since: '2026-12-28T09:30:00Z' })).toEqual({ since: '2026-12-28T09:30:00Z' });
    expect(await at(null)).toEqual({ since: '2026-12-28T09:30:01Z' });
  });

  it('is turned by the database, which only does it for a founder', async () => {
    const db = fakeDb();
    expect(await setClientAlerts(db.client, true)).toEqual({ ok: true });
    db.onRpc('set_client_alerts', { data: null, error: { code: '42501', message: 'refused' } });
    expect(await setClientAlerts(db.client, false)).toEqual({ ok: false, error: ADMIN_MESSAGES.notFounder });
    expect(db.rpcCalls).toEqual([
      { name: 'set_client_alerts', args: { p_on: true } },
      { name: 'set_client_alerts', args: { p_on: false } },
    ]);
  });
});
