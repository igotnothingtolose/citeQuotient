import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Engine } from '@cq/core';
import type { ApiTask } from '../src/api';
import type { Clock } from '../src/tasks';

export const tempDir = (): string => mkdtempSync(path.join(tmpdir(), 'cq-week1-'));

/** A clock that only moves when sleep() is called. */
export function fakeClock(
  start = new Date('2026-12-14T09:00:00.000Z'),
): Clock & { advance(ms: number): void } {
  let now = start.getTime();
  return {
    now: () => new Date(now),
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

/** A DataForSEO stand-in: task_post creates tasks; task_get answers from a script of status codes. */
export class FakeDataForSeo {
  readonly posted: Array<{ engine: Engine; bodies: Array<Readonly<Record<string, unknown>>> }> = [];
  readonly fetched: string[] = [];
  balanceValue: number | undefined = 50;
  /** Status codes per task id for successive task_get calls; the last one repeats. */
  readonly script = new Map<string, number[]>();
  /** Tags DataForSEO refuses at task_post, with this status. */
  readonly refuse = new Map<string, number>();
  private next = 1;

  balance(): Promise<number | undefined> {
    return Promise.resolve(this.balanceValue);
  }

  post(engine: Engine, bodies: readonly Readonly<Record<string, unknown>>[]): Promise<readonly ApiTask[]> {
    this.posted.push({ engine, bodies: [...bodies] });
    return Promise.resolve(
      bodies.map((body) => {
        const refused = this.refuse.get(String(body.tag));
        return {
          id: `task-${this.next++}`,
          status_code: refused ?? 20100,
          status_message: refused ? 'Refused.' : 'Task Created.',
          cost: refused ? 0 : 0.0012,
          data: { ...body },
        };
      }),
    );
  }

  get(engine: Engine, taskId: string): Promise<ApiTask> {
    this.fetched.push(taskId);
    const codes = this.script.get(taskId) ?? [20000];
    const code = codes.length > 1 ? (codes.shift() ?? 20000) : (codes[0] ?? 20000);
    if (code !== 20000)
      return Promise.resolve({ id: taskId, status_code: code, status_message: `status ${code}` });
    return Promise.resolve({
      id: taskId,
      status_code: 20000,
      status_message: 'Ok.',
      data: {
        se: engine,
        pingback_url: 'https://pingback.test/dataforseo/pingback?token=fakefakefakefake&id=$id',
      },
      result: [
        {
          markdown: `answer for ${taskId} naming Zoho CRM`,
          model: 'test-model',
          datetime: '2026-12-14 09:01:00 +00:00',
        },
      ],
    });
  }
}
