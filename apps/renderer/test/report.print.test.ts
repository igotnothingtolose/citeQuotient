import type { AuditReport, ReportBranding } from '@cq/audit';
import { auditLinkPath } from '@cq/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { printShop, readPdf, SHEET, type PrintShop } from './paper';
import { AGENCY, CORVANA, FULLEST, OURS, WORDIEST } from './reports';

/*
 * The audit report's PDF against the page it comes from (step 10 section 7: "the PDF matches the web
 * page: same blocks, A4, Devanagari rendered, under 2 MB"). CI runs this after the build.
 */

const TITLE = 'AI visibility audit · Corvana CRM';

const token = (name: string) => `${name}-report-link`.padEnd(43, '0');
const path = (name: string) => auditLinkPath(token(name));
const live = (report: AuditReport, branding: ReportBranding) => ({
  state: 'live',
  report,
  branding,
  published_at: '2026-09-07T20:05:00Z',
  expires_at: '2026-12-06T20:05:00Z',
  pdf: 'pending',
});

let shop: PrintShop;
beforeAll(async () => {
  shop = await printShop({
    shared_audit: {
      [token('agency')]: live(CORVANA, AGENCY),
      [token('ours')]: live(CORVANA, OURS),
      [token('fullest')]: live(FULLEST, AGENCY),
      [token('wordiest')]: live(WORDIEST, AGENCY),
      [token('expired')]: { state: 'expired', branding: AGENCY, expired_at: '2026-12-06T20:05:00Z' },
    },
  });
});
afterAll(() => shop?.close());

/** Section 4.4's twelve blocks and the method line, by the headings the report gives them. */
const BLOCKS = [
  'AI recommends PipeLoop in 14 of 19 buyer questions.',
  'Share of voice',
  'Questions you lose',
  'Sources AI cited',
  'Most-cited third-party sites',
  'Pages that list rivals, not you',
  'Wrong facts',
  'AI crawler access',
  'How AI describes each brand',
  'Questions you nearly win',
  /The questions? that names? Corvana/,
  'Five fixes, in order',
  'How we measured',
];

describe('the report page, printed', () => {
  it.each([
    { name: 'agency', what: 'an agency’s report', language: 'English' },
    { name: 'ours', what: 'the Free plan’s report', language: 'English' },
    { name: 'fullest', what: 'the fullest report there can be', language: 'Hindi' },
  ])('$what comes out as six A4 pages with every block of the page', async ({ name }) => {
    const before = shop.called.length;
    const started = performance.now();
    const response = await shop.ask(path(name));
    const ms = performance.now() - started;
    expect(response.status, shop.log.at(-1)).toBe(200);
    // Opened once, and not counted as one more view (F1-13).
    expect(shop.called.slice(before)).toEqual(['shared_audit']);

    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdf = readPdf(bytes);
    expect(pdf.pages).toBe(6);
    expect(pdf.a4).toBe(true);
    expect(pdf.title).toBe(TITLE);
    expect(bytes.byteLength).toBeLessThan(2_000_000);
    // Outlines of our own fonts, not whatever the machine has: ₹ and Hindi come from the third.
    expect([...pdf.fonts].sort()).toEqual(
      expect.arrayContaining(['Inter', 'Noto Sans Devanagari', 'Space Grotesk']),
    );
    // Charts are drawn, so the agency's logo is the only picture.
    expect(pdf.images).toBe(name === 'ours' ? 0 : 1);

    const paper = await shop.onPaper(path(name));
    expect(paper.sheets).toHaveLength(6);
    for (const [index, sheet] of paper.sheets.entries()) {
      expect(sheet.height, `page ${index + 1} of the ${name} report`).toBeLessThanOrEqual(SHEET.height);
      expect(sheet.wide, `page ${index + 1} of the ${name} report`).toBe(false);
    }
    const said = paper.headings.join(' | ');
    for (const block of BLOCKS) expect(said).toMatch(block);
    expect([pdf.count('H1'), pdf.count('H2'), pdf.count('H3')]).toEqual(paper.levels);
    expect(pdf.count('Table')).toBe(paper.tables);
    const heights = paper.sheets.map((sheet) => sheet.height).join(', ');
    console.info(
      `${name}: ${Math.round(ms)} ms, ${Math.round(bytes.byteLength / 1024)} KB, sheets ${heights}`,
    );
  });

  it('keeps six pages where a page has more to say than it holds', async () => {
    const heights = (await shop.onPaper(path('wordiest'))).sheets.map((sheet) => sheet.height);
    expect(Math.max(...heights)).toBeGreaterThan(SHEET.height);
    const response = await shop.ask(path('wordiest'));
    expect(response.status, shop.log.at(-1)).toBe(200);
    const { pages } = readPdf(new Uint8Array(await response.arrayBuffer()));
    expect(pages, `sheets ${heights.join(', ')} high before they were made smaller`).toBe(6);
    console.info(`wordiest: sheets ${heights.join(', ')} high`);
  });

  it('carries the agency’s links or ours, as the page does', async () => {
    const links = async (name: string) =>
      readPdf(new Uint8Array(await (await shop.ask(path(name))).arrayBuffer())).links.join(' ');
    expect(await links('agency')).toContain('https://northlight.example/call');
    expect(await links('agency')).not.toContain('citequotient');
    expect(await links('ours')).toContain('https://app.citequotient.com/sign-up');
  });

  it('never prints a notice, a page nobody shared or another site', async () => {
    for (const [name, reason] of [
      ['expired', 'the page holds no report'],
      ['unknown', 'the page answered HTTP 404'],
    ] as const) {
      const response = await shop.ask(path(name));
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'page', reason });
    }
    // Nor does a log line repeat a report's address.
    expect(shop.log.join()).not.toContain('-report-link');
  });
});
