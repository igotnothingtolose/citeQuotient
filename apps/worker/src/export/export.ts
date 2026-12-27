import { openAsBlob } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dataExportObjectKey } from '@cq/adapters';
import { csvLines, METRICS_CSV_COLUMNS, metricsCsvRows } from '@cq/core';
import {
  claimDataExport,
  dropOldExports,
  EXPORT_ATTEMPTS,
  exportedFixes,
  exportedMetrics,
  exportedProjects,
  exportedPrompts,
  exportedReports,
  exportedWeeks,
  failDataExport,
  finishDataExport,
  type Db,
  type ExportToMake,
} from '@cq/db/pipeline';
import { tellFounders, type BillingDeps } from '../billing/deps';
import {
  csvFile,
  fileNames,
  fixListCsv,
  projectNames,
  projectsCsv,
  promptsCsv,
  readme,
  reportName,
  reportsCsv,
} from './contents';
import { ZipFile } from './zip';

/*
 * The copies of their data that Owners ask for (step 15 section 4.7; F8-13, SP-33). Each is put together on
 * disk, a week of a project at a time, because years of an agency's metrics are more than this service has
 * memory for. The Owner downloads it from our storage, where it is kept for a week.
 */

const EXPORTS_PER_LOOK = 5;

/** Makes the copies that are waited for; how many. Removes those whose week is over. */
export async function makeExports(deps: BillingDeps, errors: unknown[]): Promise<number> {
  const { db, now } = deps;
  await dropOldExports(db, now());
  let made = 0;
  for (let count = 0; count < EXPORTS_PER_LOOK; count += 1) {
    const job = await claimDataExport(db, now());
    if (job === null) break;
    try {
      if (job.attempt > EXPORT_ATTEMPTS)
        throw new Error(`the worker stopped while it made the export ${job.id}, ${EXPORT_ATTEMPTS} times`);
      if (await makeExport(deps, job)) made += 1;
    } catch (error) {
      errors.push(error);
      if (await failDataExport(db, job, now()))
        await tellFounders(
          deps,
          `export ${job.workspaceId}`,
          `The copy of its data that a workspace asked for could not be made ${EXPORT_ATTEMPTS} times: workspace ${job.workspaceId}`,
          { workspace_id: job.workspaceId },
        );
    }
  }
  return made;
}

/** False when the workspace was deleted meanwhile. */
async function makeExport(deps: BillingDeps, job: ExportToMake): Promise<boolean> {
  const { db, files, now } = deps;
  const folder = await mkdtemp(path.join(tmpdir(), 'cq-export-'));
  try {
    const file = path.join(folder, 'export.zip');
    const zip = await ZipFile.create(file, now());
    let bytes;
    try {
      await addFiles(zip, deps, job.workspaceId);
      bytes = await zip.finish();
    } catch (error) {
      await zip.abandon();
      throw error;
    }
    const key = dataExportObjectKey(job.workspaceId, job.id);
    await files.putFile(key, await openAsBlob(file), 'application/zip');
    return await finishDataExport(db, job, { key, bytes }, now());
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function addFiles(
  zip: ZipFile,
  { db, files, now, product, log }: BillingDeps,
  workspaceId: string,
): Promise<void> {
  const [workspace] = await db<{ name: string }[]>`
    select name from public.workspaces where id = ${workspaceId}`;
  await zip.compress('README.txt', [readme(workspace?.name ?? '', product.name, now())]);

  const nameFile = fileNames();
  const projects = await exportedProjects(db, workspaceId);
  const nameOf = projectNames(projects);
  const metricsFile = new Map<string, string>();
  for (const { id } of projects) {
    const { weeks, brands } = await exportedWeeks(db, id);
    if (weeks.length === 0) continue;
    const name = nameFile('metrics', nameOf.get(id) ?? '', 'csv');
    metricsFile.set(id, name);
    await zip.compress(name, metricsOf(db, id, weeks, brands));
  }
  await zip.compress('projects.csv', [projectsCsv(projects, nameOf, metricsFile)]);
  await zip.compress('prompts.csv', [promptsCsv(await exportedPrompts(db, workspaceId), nameOf)]);
  await zip.compress('fix-list.csv', [fixListCsv(await exportedFixes(db, workspaceId), nameOf)]);

  const reports = [];
  for (const report of await exportedReports(db, workspaceId)) {
    const pdf = report.pdf_key === null ? null : await files.getFile(report.pdf_key);
    if (report.pdf_key !== null && pdf === null) log.warn('billing: a report’s PDF is not in our storage');
    const file = pdf && nameFile('reports', reportName(report), 'pdf');
    if (pdf && file) await zip.store(file, pdf.body);
    reports.push({ report, file });
  }
  await zip.compress('reports.csv', [reportsCsv(reports)]);
}

/** A project's metrics, week by week. */
async function* metricsOf(
  db: Db,
  projectId: string,
  weeks: readonly string[],
  brands: ReadonlyMap<string, string>,
): AsyncGenerator<string> {
  yield csvFile(METRICS_CSV_COLUMNS);
  for (const week of weeks) {
    const rows = metricsCsvRows(await exportedMetrics(db, projectId, week), (id) => brands.get(id));
    if (rows.length > 0) yield csvLines(rows);
  }
}
