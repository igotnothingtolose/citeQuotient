import {
  csvLines,
  FIX_STATUS_LABELS,
  FIX_TYPE_LABELS,
  LANGUAGE_LABELS,
  MARKET_LABELS,
  REPORT_KIND_LABELS,
  type CsvCell,
} from '@cq/core';
import type { ExportedFix, ExportedProject, ExportedPrompt, ExportedReport } from '@cq/db/pipeline';
import { INTENT_LABELS, type PromptIntent } from '@cq/onboarding';
import { readFixBrief } from '@cq/source-gaps';

/*
 * What a workspace's copy of its data says, file by file (step 15 section 4.7; F8-13): its projects,
 * prompts, metrics, reports and fix list, as the app shows them. The answers of the engines are not among
 * them (SP-33). Pure functions, but for the names already given.
 */

/** A UTF-8 byte order mark, so spreadsheets read Devanagari and ₹ correctly. */
const BOM = '\uFEFF';

/** The start of a CSV file, and all of it when it is short. */
export const csvFile = (columns: readonly string[], rows: readonly (readonly CsvCell[])[] = []): string =>
  `${BOM}${csvLines([columns, ...rows])}`;

const day = (at: Date | null): string => at?.toISOString().slice(0, 10) ?? '';
const list = (items: readonly string[]): string => items.join('; ');
const capitalise = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** Gives each file a name of its own: "metrics/Corvana CRM (2).csv" for the second of that name. */
export function fileNames(): (folder: string, name: string, extension: string) => string {
  // Two names that differ in capitals only are one file on many computers.
  const taken = new Set<string>();
  return (folder, name, extension) => {
    const plain = name
      .replace(/[\p{Cc}<>:"/\\|?*]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
    for (let copy = 1; ; copy += 1) {
      const path = `${folder}/${plain}${copy === 1 ? '' : ` (${copy})`}.${extension}`;
      if (taken.has(path.toLowerCase())) continue;
      taken.add(path.toLowerCase());
      return path;
    }
  };
}

/** What each project is called in the files: its brand, with market and language where two have the same. */
export function projectNames(projects: readonly ExportedProject[]): ReadonlyMap<string, string> {
  const key = (brand: string) => brand.trim().toLowerCase();
  const alike = (brand: string) => projects.filter((project) => key(project.brand) === key(brand)).length;
  return new Map(
    projects.map(({ id, brand, market, language }) => [
      id,
      alike(brand) === 1
        ? brand.trim()
        : `${brand.trim()} (${MARKET_LABELS[market]}, ${LANGUAGE_LABELS[language]})`,
    ]),
  );
}

export const projectsCsv = (
  projects: readonly ExportedProject[],
  nameOf: ReadonlyMap<string, string>,
  metricsFile: ReadonlyMap<string, string>,
): string =>
  csvFile(
    ['Project', 'Domains', 'Other names', 'Rivals', 'Market', 'Language', 'Status', 'Added', 'Metrics'],
    projects.map(({ id, domains, names, rivals, market, language, status, created_at }) => [
      nameOf.get(id),
      list(domains),
      list(names),
      list(rivals),
      MARKET_LABELS[market],
      LANGUAGE_LABELS[language],
      capitalise(status),
      day(created_at),
      metricsFile.get(id) ?? 'No numbers yet',
    ]),
  );

export const promptsCsv = (prompts: readonly ExportedPrompt[], nameOf: ReadonlyMap<string, string>): string =>
  csvFile(
    [
      'Project',
      'Prompt',
      'Version',
      'Intent',
      'Language',
      'Country',
      'Schedule',
      'Status',
      'Branded',
      'Added',
    ],
    prompts.map((prompt) => [
      nameOf.get(prompt.project_id),
      prompt.text,
      prompt.version,
      INTENT_LABELS[prompt.intent as PromptIntent],
      LANGUAGE_LABELS[prompt.language],
      MARKET_LABELS[prompt.country],
      capitalise(prompt.schedule),
      capitalise(prompt.status),
      prompt.is_branded ? 'Yes' : 'No',
      day(prompt.created_at),
    ]),
  );

export const fixListCsv = (fixes: readonly ExportedFix[], nameOf: ReadonlyMap<string, string>): string =>
  csvFile(
    [
      'Project',
      'Fix',
      'Type',
      'Page',
      'What we found',
      'What to do',
      'Why',
      'Outline',
      'Note to send',
      'Priority',
      'Status',
      'Owner',
      'Due',
      'Notes',
      'Added',
      'Done',
      'Won',
      'Why it counts as won',
    ],
    fixes.map((fix) => {
      const brief = readFixBrief(fix.brief);
      return [
        nameOf.get(fix.project_id),
        fix.title,
        FIX_TYPE_LABELS[fix.type],
        fix.page_url,
        fix.finding_note,
        brief?.what,
        brief?.why,
        brief?.outline.join('\n'),
        brief?.outreach,
        capitalise(fix.priority),
        FIX_STATUS_LABELS[fix.status],
        fix.owner || 'Unassigned',
        fix.due_on,
        fix.notes,
        day(fix.created_at),
        day(fix.done_at),
        day(fix.won_at),
        fix.won_note,
      ];
    }),
  );

/** What a report's PDF is called: "Corvana CRM - November 2026 report". */
export const reportName = ({ kind, brand, title, made_at }: ExportedReport): string =>
  kind === 'audit' ? `${brand} - AI visibility audit ${day(made_at)}` : `${brand} - ${title ?? day(made_at)}`;

/** The reports, each with its PDF among the files, or null when it is not. */
export const reportsCsv = (
  reports: readonly { readonly report: ExportedReport; readonly file: string | null }[],
): string =>
  csvFile(
    ['Report', 'Brand', 'Title', 'Domain', 'Market', 'First day', 'Last day', 'Ready on', 'PDF'],
    reports.map(({ report, file }) => [
      report.kind === 'audit' ? 'Audit' : REPORT_KIND_LABELS[report.kind],
      report.brand,
      report.title,
      report.domain,
      MARKET_LABELS[report.market],
      report.first_day,
      report.last_day,
      day(report.made_at),
      file ?? 'No PDF',
    ]),
  );

const WHEN = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});

/** README.txt: what each file is, and how to read the numbers. */
export const readme = (workspace: string, product: string, at: Date): string =>
  `${workspace}: a copy of your data in ${product}
Made on ${WHEN.format(at)} UTC

projects.csv    The brands you track, with their domains, rivals and settings
prompts.csv     The prompts of each project, as they are worded now
metrics         A file for each project, with the numbers of every week
fix-list.csv    The fixes, each with its brief, its owner and where it stands
reports.csv     The reports that went out, and your audits
reports         The PDFs of the monthly reports and the audits

The .csv files open in Excel, Google Sheets and Numbers. Dates are year-month-day, in UTC.

HOW TO READ THE METRICS

Week is the Monday it starts on. Shown is the number as the app shows it, and Value the same before it is
rounded: 0.381 is 38.1%. Where there is no number, "Reason for no value" says why; it is never a zero.
Lowest run and Highest run are the range across the runs of that week, and Runs says how many there were.
Change verdict says whether the change since the week before is real or within normal swing.

WHAT IS NOT IN IT

The answers of the AI engines stay in the app, and your reports quote from them. Your invoices are on the
billing page, each as a PDF.
`.replaceAll('\n', '\r\n');
