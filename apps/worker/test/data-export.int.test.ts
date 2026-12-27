import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dataExportObjectKey } from '@cq/adapters';
import {
  asUser,
  DATABASE_URL,
  fillAudit,
  fillPipeline,
  fillReport,
  fillSources,
  fillWorkspace,
  inRolledBackTransaction,
  type TestUser,
  type Tx,
} from '@cq/db/testing';
import postgres from 'postgres';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MINUTE_MS, start } from './billing-support';
import { filesIn } from './unzip';

/*
 * The copy of its data that a workspace's Owner asks for (step 15 section 4.7; F8-13, SP-33), from the request
 * to the file in our storage. Who may ask, and how often, is told in `packages/db`.
 */

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());
const inTest = (work: (tx: Tx) => Promise<void>) => inRolledBackTransaction(sql, work);

/** Where the worker puts a file together: each test's own, to see that nothing is left there. */
let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'cq-export-test-'));
  vi.stubEnv('TMPDIR', folder);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true });
});

const PDF = new TextEncoder().encode('%PDF-1.7 a report');

/** An agency whose Owner asks for a copy, on the database's own clock. */
async function begin(tx: Tx) {
  const story = await start(tx);
  let now = new Date(Date.now() + MINUTE_MS);
  story.at(now);
  const { owner, workspaceId } = story;
  const read = async () => {
    const [row] = await tx<{ id: string; state: string; bytes: number | null }[]>`
      select id, state, bytes::float8 as bytes from public.data_exports where workspace_id = ${workspaceId}`;
    return row!;
  };
  return {
    ...story,
    read,
    ask: () => asUser(tx, owner, (as) => as`select public.request_data_export(${workspaceId})`),
    /** The files in the copy. */
    open: async () => {
      const file = await story.store.getFile(dataExportObjectKey(workspaceId, (await read()).id));
      expect(file!.contentType).toBe('application/zip');
      return filesIn(file!.body);
    },
    wait: (minutes: number) => {
      now = new Date(now.getTime() + minutes * MINUTE_MS);
      story.at(now);
    },
  };
}

async function fillClient(tx: Tx, owner: TestUser, workspaceId: string) {
  const rows = await fillWorkspace(tx, owner, workspaceId);
  const project = { workspaceId, projectId: rows.projectId };
  // An answer, which says "Corvana is a CRM."
  await fillPipeline(tx, workspaceId, rows);
  const { fixId } = await fillSources(tx, workspaceId, rows);
  await tx`
    update public.fixes
    set owner_role = 'Agency content lead', owner_id = ${owner.id}, notes = 'Ask for the ₹999 plan', brief_at = now(),
        brief = ${tx.json({ version: 1, source: 'template', what: 'Write the page', why: 'Two lost questions', outline: [] })}
    where id = ${fixId}`;
  const week = (monday: string, metric: string, value: number, brandId: string, detail: string) => tx`
    insert into public.metric_values (workspace_id, project_id, week, grain, brand_id, metric, value, numerator,
                                      denominator, range_low, range_high, runs, n_valid, n_requested, verdict, detail)
    values (${workspaceId}, ${rows.projectId}, ${monday}, 'week', ${brandId}, ${metric}, ${value}, 112, 294, 0.35,
            0.4, 3, 294, 300, 'within_normal_swing', ${tx.json({ quote: detail })})`;
  await week('2026-11-30', 'mention_rate', 0.381, rows.clientBrandId, 'the best CRM, says the answer');
  await week('2026-11-23', 'mention_rate', 0.352, rows.clientBrandId, 'simple pipeline that SMEs love');
  await week('2026-11-30', 'share_of_voice', 0.279, rows.rivalBrandId, 'simple pipeline that SMEs love');
  await week('2026-11-30', 'phrases', 2, rows.clientBrandId, 'simple pipeline that SMEs love');
  return { ...rows, ...project };
}

describe('a copy of a workspace’s data (F8-13, SP-33)', () => {
  it('has its projects, prompts, metrics, fix list and reports, and none of the answers', async () => {
    await inTest(async (tx) => {
      const { owner, workspaceId, store, exports, ask, read, open } = await begin(tx);
      const project = await fillClient(tx, owner, workspaceId);
      // The same brand in another market, put away before it had any numbers.
      await tx`insert into public.projects (workspace_id, brand_name, market, language, status)
               values (${workspaceId}, 'Corvana CRM', 'US', 'en', 'archived')`;
      const release = async (
        key: string | null,
        title: string,
        options: Parameters<typeof fillReport>[2],
      ) => {
        const { reportId } = await fillReport(tx, project, options);
        await tx`
          update public.client_reports
          set state = 'released', released_at = now(), report = report || ${tx.json({ title })}, pdf_key = ${key},
              pdf_state = ${key ? 'ready' : 'none'}
          where id = ${reportId}`;
      };
      await release('reports/clients/one.pdf', 'October 2026 report', { from: '2026-10-01' });
      await release(null, 'Week of 2 November 2026', { kind: 'weekly', from: '2026-11-02' });
      await store.putFile('reports/clients/one.pdf', PDF, 'application/pdf');
      // An audit whose PDF is lost.
      const { auditId } = await fillAudit(tx, workspaceId, { domain: 'sundial.in' });
      await tx`update public.audits set pdf_state = 'ready', pdf_key = 'reports/audits/lost.pdf' where id = ${auditId}`;

      await ask();
      expect(await exports()).toEqual({ made: 1 });
      expect(await exports()).toEqual({ made: 0 });
      const { id, state, bytes } = await read();
      expect(state).toBe('ready');
      expect(store.files.get(dataExportObjectKey(workspaceId, id))!.body).toHaveLength(bytes!);

      const files = await open();
      expect([...files.keys()]).toEqual([
        'README.txt',
        'metrics/Corvana CRM (India, English).csv',
        'projects.csv',
        'prompts.csv',
        'fix-list.csv',
        'reports/Corvana CRM - October 2026 report.pdf',
        'reports.csv',
      ]);
      expect(files.get('README.txt')).toMatch(/^Northlight Digital: a copy of your data in CiteQuotient/);
      const linesOf = (name: string) => files.get(name)!.trimEnd().split('\r\n');
      const metrics = linesOf('metrics/Corvana CRM (India, English).csv');
      expect(metrics[0]).toMatch(/^\uFEFFWeek,Prompts,Engine/);
      expect(metrics.slice(1).map((line) => line.split(',').slice(0, 10).join(','))).toEqual([
        '2026-11-23,Non-branded,All engines,All intents,All languages,,Corvana,Mention rate,35.2%,0.352',
        '2026-11-30,Non-branded,All engines,All intents,All languages,,Corvana,Mention rate,38.1%,0.381',
        '2026-11-30,Non-branded,All engines,All intents,All languages,,PipeLoop,Share of voice,27.9%,0.279',
      ]);
      expect(linesOf('projects.csv').slice(1)).toEqual([
        expect.stringMatching(
          /^"Corvana CRM \(India, English\)",corvana\.com,.*,PipeLoop,India,English,Active,/,
        ),
        expect.stringMatching(
          /^"Corvana CRM \(United States, English\)",,,,United States,English,Archived,.*,No numbers yet$/,
        ),
      ]);
      expect(linesOf('prompts.csv').slice(1)).toEqual([
        expect.stringMatching(
          /^"Corvana CRM \(India, English\)",best crm for small business in india,1,Discovery,/,
        ),
      ]);
      expect(linesOf('fix-list.csv').slice(1)).toEqual([
        expect.stringMatching(
          /Write the page,Two lost questions,.*,Agency content lead · priya[^,]*,,Ask for the ₹999 plan,/,
        ),
      ]);
      expect(linesOf('reports.csv').slice(1).sort()).toEqual([
        expect.stringMatching(/^Audit,.*,sundial\.in,India,,,.*,No PDF$/),
        expect.stringMatching(
          /^Monthly report,Corvana CRM,October 2026 report,,India,2026-10-01,2026-10-31,.*,reports\/Corvana CRM - October 2026 report\.pdf$/,
        ),
        expect.stringMatching(/^Weekly summary,Corvana CRM,Week of 2 November 2026,.*,No PDF$/),
      ]);
      expect(files.get('reports/Corvana CRM - October 2026 report.pdf')).toBe('%PDF-1.7 a report');

      const everything = [...files.values()].join('\n');
      for (const words of ['Corvana is a CRM', 'says the answer', 'SMEs love', 'cost', 'dataforseo'])
        expect(everything).not.toContain(words);
      expect(await readdir(folder)).toEqual([]);
    });
  });

  it('is there for a workspace that has nothing yet', async () => {
    await inTest(async (tx) => {
      const { exports, ask, open } = await begin(tx);
      await ask();
      expect(await exports()).toEqual({ made: 1 });
      expect([...(await open()).keys()]).toEqual([
        'README.txt',
        'projects.csv',
        'prompts.csv',
        'fix-list.csv',
        'reports.csv',
      ]);
    });
  });

  it('is tried three times, then said to have failed, and can be asked for again', async () => {
    await inTest(async (tx) => {
      const { exports, ask, read, wait, store, told, workspaceId } = await begin(tx);
      const put = store.putFile.bind(store);
      store.putFile = () => Promise.reject(new Error('R2 is away'));
      await ask();
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect((await read()).state).toBe('requested');
        await expect(exports()).rejects.toThrow('R2 is away');
        // Not again at once.
        expect(await exports()).toEqual({ made: 0 });
        wait(2);
      }
      expect((await read()).state).toBe('failed');
      expect(told).toEqual([
        {
          subject: `export ${workspaceId}`,
          message: `The copy of its data that a workspace asked for could not be made 3 times: workspace ${workspaceId}`,
        },
      ]);
      expect(await readdir(folder)).toEqual([]);

      store.putFile = put;
      await ask();
      // Asked for on the database's clock, which this story is a few minutes ahead of.
      expect(await exports()).toEqual({ made: 1 });
      expect((await read()).state).toBe('ready');
    });
  });

  it('is given up when the worker stopped halfway each time', async () => {
    await inTest(async (tx) => {
      const { exports, ask, read, told, workspaceId } = await begin(tx);
      await ask();
      await tx`update public.data_exports set attempts = 3 where workspace_id = ${workspaceId}`;
      await expect(exports()).rejects.toThrow('the worker stopped while it made the export');
      expect((await read()).state).toBe('failed');
      expect(told).toHaveLength(1);
    });
  });

  it('leaves nothing in our storage when its workspace is deleted meanwhile', async () => {
    await inTest(async (tx) => {
      const { exports, ask, store, workspaceId } = await begin(tx);
      const put = store.putFile.bind(store);
      store.putFile = async (...file) => {
        await tx`delete from public.workspaces where id = ${workspaceId}`;
        // The file it might have stored is already looked for and not found.
        await tx`delete from private.files_to_delete`;
        await put(...file);
      };
      await ask();
      expect(await exports()).toEqual({ made: 0 });
      const [stored] = [...store.files.keys()];
      expect(await tx`select key from private.files_to_delete`).toMatchObject([{ key: stored }]);
    });
  });
});
