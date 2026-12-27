import type * as Pipeline from '@cq/db/pipeline';
import { describe, expect, it, vi } from 'vitest';
import { billingClosingJob } from '../src/billing/billing';
import type { BillingDeps } from '../src/billing/deps';

/*
 * A workspace that the database will not delete (step 15 section 4.8; F8-14). What a deletion does is told in
 * `billing-closing.int.test.ts`; making one fail there would take a lock on every workspace.
 */

vi.mock('@cq/db/pipeline', async (original) => ({
  ...(await original<typeof Pipeline>()),
  workspacesToDelete: () => Promise.resolve(['first', 'stuck', 'last']),
  deleteWorkspace: (_db: unknown, id: string) =>
    id === 'stuck'
      ? Promise.reject(new Error('this one stays'))
      : Promise.resolve({ outcome: 'deleted', slackTokenBox: null }),
  deleteUnusedTasks: () => Promise.resolve(0),
}));

describe('a workspace that cannot be deleted', () => {
  it('holds up no other, and we hear of it', async () => {
    const said: string[] = [];
    const log = { info: (line: string) => said.push(line), warn: (line: string) => said.push(line) };
    const deps = { log, now: () => new Date('2026-12-27T00:00:00Z') } as unknown as BillingDeps;
    await expect(billingClosingJob(deps)()).rejects.toThrow('this one stays');
    expect(said).toEqual([
      'billing: the workspace first is deleted',
      'billing: the workspace stuck could not be deleted',
      'billing: the workspace last is deleted',
    ]);
  });
});
