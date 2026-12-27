import type { ExportedFix, ExportedProject, ExportedReport } from '@cq/db/pipeline';
import { describe, expect, it } from 'vitest';
import {
  csvFile,
  fileNames,
  fixListCsv,
  projectNames,
  projectsCsv,
  readme,
  reportName,
  reportsCsv,
} from '../src/export/contents';

const AT = new Date('2026-12-27T14:20:36Z');

const project = (id: string, over: Partial<ExportedProject> = {}): ExportedProject => ({
  id,
  brand: 'Corvana CRM',
  domains: ['corvana.com', 'corvana.in'],
  names: ['Corvana', 'कोर्वाना'],
  rivals: ['PipeLoop'],
  market: 'IN',
  language: 'en',
  status: 'active',
  created_at: AT,
  ...over,
});

const report = (over: Partial<ExportedReport> = {}): ExportedReport => ({
  kind: 'monthly',
  brand: 'Corvana CRM',
  title: 'November 2026 report',
  domain: null,
  market: 'IN',
  first_day: '2026-11-01',
  last_day: '2026-11-30',
  made_at: AT,
  pdf_key: null,
  ...over,
});

const lines = (csv: string) =>
  csv
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split('\r\n');

describe('the names of its files', () => {
  it('are the brands’, without what a file’s name cannot hold, and each its own', () => {
    const name = fileNames();
    expect(name('metrics', 'Corvana CRM', 'csv')).toBe('metrics/Corvana CRM.csv');
    expect(name('metrics', 'corvana crm', 'csv')).toBe('metrics/corvana crm (2).csv');
    expect(name('reports', 'Corvana CRM', 'pdf')).toBe('reports/Corvana CRM.pdf');
    expect(name('metrics', '../../etc/passwd', 'csv')).toBe('metrics/.. .. etc passwd.csv');
    expect(name('metrics', 'A/B: "Best"\n?', 'csv')).toBe('metrics/A B Best.csv');
    expect(name('metrics', 'सीआरएम', 'csv')).toBe('metrics/सीआरएम.csv');
    expect(name('metrics', 'x'.repeat(300), 'csv')).toHaveLength('metrics/.csv'.length + 100);
  });

  it('tell apart two projects of one brand, and two reports of one month', () => {
    const names = projectNames([
      project('a'),
      project('b', { brand: 'corvana crm ', market: 'US' }),
      project('c', { brand: 'Sundial' }),
    ]);
    expect([...names.values()]).toEqual([
      'Corvana CRM (India, English)',
      'corvana crm (United States, English)',
      'Sundial',
    ]);
    const name = fileNames();
    expect(name('reports', reportName(report()), 'pdf')).toBe(
      'reports/Corvana CRM - November 2026 report.pdf',
    );
    expect(name('reports', reportName(report()), 'pdf')).toBe(
      'reports/Corvana CRM - November 2026 report (2).pdf',
    );
    expect(reportName(report({ kind: 'audit', title: null }))).toBe(
      'Corvana CRM - AI visibility audit 2026-12-27',
    );
  });
});

describe('its lists', () => {
  it('start with the mark that spreadsheets need for Hindi and ₹', () => {
    expect(csvFile(['Project'], [['सीआरएम, ₹999']])).toBe('\uFEFFProject\r\n"सीआरएम, ₹999"\r\n');
  });

  it('have a line for each project, with where its metrics are', () => {
    const projects = [project('a'), project('b', { brand: 'Sundial', status: 'archived', names: [] })];
    const csv = projectsCsv(projects, projectNames(projects), new Map([['a', 'metrics/Corvana CRM.csv']]));
    expect(lines(csv)).toEqual([
      'Project,Domains,Other names,Rivals,Market,Language,Status,Added,Metrics',
      'Corvana CRM,corvana.com; corvana.in,Corvana; कोर्वाना,PipeLoop,India,English,Active,2026-12-27,metrics/Corvana CRM.csv',
      'Sundial,corvana.com; corvana.in,,PipeLoop,India,English,Archived,2026-12-27,No numbers yet',
    ]);
  });

  it('have a line for each fix, with its brief when it has one', () => {
    const fix: ExportedFix = {
      project_id: 'a',
      type: 'comparison_page',
      title: 'Publish a comparison page',
      page_url: null,
      finding_note: null,
      priority: 'normal',
      status: 'in_progress',
      owner: '',
      due_on: '2026-12-31',
      notes: '=HYPERLINK("https://example.com")',
      brief: {
        version: 1,
        source: 'template',
        what: 'Write a page',
        why: 'Rivals have one',
        outline: ['Prices', 'Features'],
      },
      created_at: AT,
      done_at: null,
      won_at: null,
      won_note: null,
    };
    const csv = fixListCsv([fix, { ...fix, brief: null, notes: '' }], new Map([['a', 'Corvana CRM']]));
    const [heading, first, ...rest] = lines(csv);
    expect(heading!.split(',')).toHaveLength(18);
    expect(first).toBe(
      'Corvana CRM,Publish a comparison page,Create a comparison page,,,Write a page,Rivals have one,"Prices\nFeatures",,Normal,In progress,Unassigned,2026-12-31,"\'=HYPERLINK(""https://example.com"")",2026-12-27,,,',
    );
    expect(rest).toEqual([
      'Corvana CRM,Publish a comparison page,Create a comparison page,,,,,,,Normal,In progress,Unassigned,2026-12-31,,2026-12-27,,,',
    ]);
  });

  it('say which reports have a PDF', () => {
    const audit = report({
      kind: 'audit',
      title: null,
      domain: 'sundial.in',
      first_day: null,
      last_day: null,
    });
    const csv = reportsCsv([
      { report: report(), file: 'reports/one.pdf' },
      { report: report({ kind: 'weekly', title: 'Week of 2 November' }), file: null },
      { report: audit, file: null },
    ]);
    expect(lines(csv).slice(1)).toEqual([
      'Monthly report,Corvana CRM,November 2026 report,,India,2026-11-01,2026-11-30,2026-12-27,reports/one.pdf',
      'Weekly summary,Corvana CRM,Week of 2 November,,India,2026-11-01,2026-11-30,2026-12-27,No PDF',
      'Audit,Corvana CRM,,sundial.in,India,,,2026-12-27,No PDF',
    ]);
  });
});

it('explains itself in README.txt', () => {
  const text = readme('Northlight Digital', 'CiteQuotient', AT);
  expect(text).toMatch(
    /^Northlight Digital: a copy of your data in CiteQuotient\r\nMade on 27 December 2026 at 14:20 UTC\r\n/,
  );
  expect(text).toContain('The answers of the AI engines stay in the app');
  expect(Math.max(...text.split('\r\n').map((line) => line.length))).toBeLessThanOrEqual(110);
});
