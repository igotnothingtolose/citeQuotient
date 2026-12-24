import { reportLinkPath } from '@cq/core';
import type { ClientReport, ClientReportBranding } from '@cq/reports';
import { SAMPLE_WEEKLY } from '@cq/reports/sample';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENCY, COMMENTS, CORVANA, FULLEST, OURS, WORDIEST } from './client-reports';
import { printShop, readPdf, SHEET, type PrintShop } from './paper';

/*
 * A client's monthly report as a PDF against the page it comes from (step 13 section 7; F6-04, F6-10,
 * F6-15): the demo report's four A4 pages, however much a month has to say, and nothing of ours in an
 * agency's. CI runs this after the build.
 */

const AGENCY_PATH = 'northlight-digital';
const token = (name: string) => `${name}-client-report`.padEnd(43, '0');
const path = (name: string) => reportLinkPath(AGENCY_PATH, token(name));
const live = (report: ClientReport, branding: ClientReportBranding, comments = {}) => ({
  state: 'live',
  path: AGENCY_PATH,
  draft: false,
  send_on: '2026-12-01',
  released_at: '2026-12-01T01:30:00Z',
  report,
  branding,
  comments,
  pdf: 'pending',
});

let shop: PrintShop;
beforeAll(async () => {
  shop = await printShop({
    shared_report: {
      [token('agency')]: live(CORVANA, AGENCY),
      [token('ours')]: live(CORVANA, OURS),
      [token('fullest')]: live(FULLEST, AGENCY, COMMENTS),
      [token('wordiest')]: live(WORDIEST, AGENCY, COMMENTS),
      [token('weekly')]: live(SAMPLE_WEEKLY, AGENCY),
      [token('stopped')]: {
        state: 'stopped',
        path: AGENCY_PATH,
        agency: {
          name: 'Northlight',
          white_label: true,
          branding: null,
          contact: 'priya@northlight.example',
        },
      },
    },
  });
});
afterAll(() => shop?.close());

const print = async (name: string) => {
  const response = await shop.ask(path(name));
  expect(response.status, shop.log.at(-1)).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { bytes, pdf: readPdf(bytes) };
};

/** Section 4.4's blocks, by the headings the demo report gives them. */
const BLOCKS = [
  'Share of voice rose from 11% to 14% in November',
  'Weekly share of voice',
  'What changed',
  'The four metrics',
  'Share of voice by engine',
  'Wins and losses',
  'How AI describes each brand',
  'Questions that name Corvana',
  'Cited pages',
  'Actions completed',
  'Before and after',
  'How we measured',
];

describe('a client’s monthly report, printed', () => {
  it.each([
    { name: 'agency', what: 'an agency’s report' },
    { name: 'ours', what: 'a report on our own plans' },
    { name: 'fullest', what: 'the fullest month there can be, with a comment at every number,' },
  ])('$what comes out as four A4 pages with every block of the page', async ({ name }) => {
    const before = shop.called.length;
    const { bytes, pdf } = await print(name);
    // Opened once, and not counted as one more view (F6-11).
    expect(shop.called.slice(before)).toEqual(['shared_report']);
    expect(pdf.pages).toBe(4);
    expect(pdf.a4).toBe(true);
    expect(pdf.title).toBe('November 2026 report · Corvana CRM');
    // The chart is drawn, so the agency's logo is the only picture, and the file stays small (section 4.9).
    expect(pdf.images).toBe(name === 'ours' ? 0 : 1);
    expect(bytes.byteLength).toBeLessThan(2_000_000);
    expect([...pdf.fonts]).toEqual(expect.arrayContaining(['Inter', 'Space Grotesk']));

    const paper = await shop.onPaper(path(name));
    expect(paper.sheets).toHaveLength(4);
    expect(paper.sheets.some((sheet) => sheet.wide)).toBe(false);
    const said = paper.headings.join(' | ');
    for (const block of BLOCKS) expect(said).toContain(block);
    expect([pdf.count('H1'), pdf.count('H2'), pdf.count('H3')]).toEqual(paper.levels);
    expect(pdf.count('Table')).toBe(paper.tables);
    const heights = paper.sheets.map((sheet) => sheet.height).join(', ');
    console.info(`${name}: ${Math.round(bytes.byteLength / 1024)} KB, sheets ${heights}`);
  });

  it('fits its pages as they are when a month is like the demo report’s', async () => {
    for (const { height } of (await shop.onPaper(path('agency'))).sheets)
      expect(height).toBeLessThanOrEqual(SHEET.height);
  });

  it('keeps four pages when questions and actions are as long as they may be', async () => {
    const heights = (await shop.onPaper(path('wordiest'))).sheets.map((sheet) => sheet.height);
    expect(Math.max(...heights)).toBeGreaterThan(SHEET.height);
    const { pdf } = await print('wordiest');
    expect(pdf.pages, `sheets ${heights.join(', ')} high before they were made smaller`).toBe(4);
  });

  it('opens the answers it cites, and names us nowhere in an agency’s file (F6-15)', async () => {
    const { pdf } = await print('agency');
    const links = pdf.links.join(' ');
    expect(links).toContain(`/e/${token('agency')}/${CORVANA.evidence[0]}`);
    expect(links).toContain('https://northlight.example/call');
    expect(pdf.plain).not.toMatch(/citequotient/i);
  });

  it('is never printed of a weekly summary, a link that has stopped or one nobody issued', async () => {
    for (const [name, reason] of [
      ['weekly', 'the page holds no report'],
      ['stopped', 'the page holds no report'],
      ['unknown', 'the page answered HTTP 404'],
    ] as const) {
      const response = await shop.ask(path(name));
      expect(response.status, name).toBe(502);
      expect(await response.json(), name).toEqual({ error: 'page', reason });
    }
    // Nor does a log line repeat a report's address.
    expect(shop.log.join()).not.toContain('-client-report');
  });
});
