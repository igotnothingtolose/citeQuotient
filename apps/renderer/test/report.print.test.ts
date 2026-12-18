import type { AuditReport, ReportBranding } from '@cq/audit';
import { auditLinkPath } from '@cq/core';
import type { Browser } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { launchChromium } from '../src/launch';
import { createPrinter, type Printer } from '../src/printer';
import { AGENCY, CORVANA, FULLEST, OURS, WORDIEST } from './reports';
import { startWebApp, type WebApp } from './web-app';

/*
 * The PDF against the page it comes from (step 10 section 7: "the PDF matches the web page: same
 * blocks, A4, Devanagari rendered, under 2 MB"): the built web app, a real browser, and the service's
 * own route in between, as the worker calls it. CI runs this after the build.
 */

const RENDERER_TOKEN = 'r'.repeat(40);
const A4 = { width: 595, height: 842 };
const TITLE = 'AI visibility audit · Corvana CRM';

const token = (name: string) => `${name}-report-link`.padEnd(43, '0');
const live = (report: AuditReport, branding: ReportBranding) => ({
  state: 'live',
  report,
  branding,
  published_at: '2026-09-07T20:05:00Z',
  expires_at: '2026-12-06T20:05:00Z',
  pdf: 'pending',
});

/** What a PDF from Chromium says about itself: its dictionaries are plain text. */
function readPdf(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString('latin1');
  const every = (pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1] ?? '');
  const [title = ''] = every(/\/Title <FEFF([0-9A-F]+)>/g);
  const elements = every(/\/S \/(\w+)/g);
  return {
    pages: every(/\/Type \/Page\b(?!s)()/g).length,
    sizes: [...new Set(every(/\/MediaBox \[([^\]]*)\]/g))].map((box) => box.split(' ').map(Number)),
    title: Buffer.from(title, 'hex').swap16().toString('utf16le'),
    fonts: new Set(every(/\/FontFamily \(([^)]*)\)/g).map((name) => name.replace(/ Light$/, ''))),
    images: every(/\/Subtype \/(Image)\b/g).length,
    links: every(/\/URI \(([^)]*)\)/g),
    /** How many elements of a kind it is tagged with, for screen readers. */
    count: (kind: string) => elements.filter((element) => element === kind).length,
  };
}

let app: WebApp;
let browser: Browser;
let printer: Printer;
const log: string[] = [];

const ask = (name: string): Promise<Response> =>
  Promise.resolve(
    createApp({
      env: { APP_ENV: 'test', RENDERER_TOKEN },
      printer,
      sendTestError: () => Promise.reject(new Error('unused')),
      reportError: (error) => void log.push(String(error)),
      log: (line) => void log.push(line),
    }).request('/pdf', {
      method: 'POST',
      headers: { authorization: `Bearer ${RENDERER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path: auditLinkPath(token(name)) }),
    }),
  );

beforeAll(async () => {
  const closed = { state: 'expired', branding: AGENCY, expired_at: '2026-12-06T20:05:00Z' };
  app = await startWebApp({
    [token('agency')]: live(CORVANA, AGENCY),
    [token('ours')]: live(CORVANA, OURS),
    [token('fullest')]: live(FULLEST, AGENCY),
    [token('wordiest')]: live(WORDIEST, AGENCY),
    [token('expired')]: closed,
  });
  browser = await launchChromium('test');
  printer = createPrinter({ appUrl: app.url, launch: () => Promise.resolve(browser) });
});

afterAll(async () => {
  await printer?.close();
  await browser?.close();
  await app?.close();
});

/** The page as paper, before it is printed: what each sheet shows, and whether it fits. */
async function onPaper(name: string) {
  // A sheet's printable area: A4 less the margins of the report's @page rule, at 96 dots an inch.
  const context = await browser.newContext({ viewport: { width: 680, height: 1038 } });
  try {
    const page = await context.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.goto(`${app.url}${auditLinkPath(token(name))}`, { waitUntil: 'networkidle' });
    return await page.evaluate(() => {
      const shown = (selector: string) =>
        [...document.querySelectorAll(selector)].filter((found) => found.getClientRects().length > 0);
      const words = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ').trim();
      return {
        sheets: shown('.paper').map((sheet) => ({
          height: Math.round(sheet.getBoundingClientRect().height),
          wide: sheet.scrollWidth > sheet.clientWidth,
        })),
        headings: shown('h1, h2, h3').map(words),
        tables: shown('table').length,
        levels: ['h1', 'h2', 'h3'].map((level) => shown(level).length),
      };
    });
  } finally {
    await context.close();
  }
}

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
    const before = app.called.length;
    const started = performance.now();
    const response = await ask(name);
    const ms = performance.now() - started;
    expect(response.status, log.at(-1)).toBe(200);
    // Opened once, and not counted as one more view (F1-13).
    expect(app.called.slice(before)).toEqual(['shared_audit']);

    const bytes = new Uint8Array(await response.arrayBuffer());
    const pdf = readPdf(bytes);
    expect(pdf.pages).toBe(6);
    expect(pdf.sizes).toHaveLength(1);
    const [left, bottom, width, height] = pdf.sizes[0]!;
    expect([left, bottom]).toEqual([0, 0]);
    expect(Math.abs(width! - A4.width)).toBeLessThan(1);
    expect(Math.abs(height! - A4.height)).toBeLessThan(1);
    expect(pdf.title).toBe(TITLE);
    expect(bytes.byteLength).toBeLessThan(2_000_000);
    // Outlines of our own fonts, not whatever the machine has: ₹ and Hindi come from the third.
    expect([...pdf.fonts].sort()).toEqual(
      expect.arrayContaining(['Inter', 'Noto Sans Devanagari', 'Space Grotesk']),
    );
    // Charts are drawn, so the agency's logo is the only picture.
    expect(pdf.images).toBe(name === 'ours' ? 0 : 1);

    const paper = await onPaper(name);
    expect(paper.sheets).toHaveLength(6);
    for (const [index, sheet] of paper.sheets.entries()) {
      expect(sheet.height, `page ${index + 1} of the ${name} report`).toBeLessThanOrEqual(1038);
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
    const heights = (await onPaper('wordiest')).sheets.map((sheet) => sheet.height);
    expect(Math.max(...heights)).toBeGreaterThan(1038);
    const response = await ask('wordiest');
    expect(response.status, log.at(-1)).toBe(200);
    const { pages } = readPdf(new Uint8Array(await response.arrayBuffer()));
    expect(pages, `sheets ${heights.join(', ')} high before they were made smaller`).toBe(6);
    console.info(`wordiest: sheets ${heights.join(', ')} high`);
  });

  it('carries the agency’s links or ours, as the page does', async () => {
    const links = async (name: string) =>
      readPdf(new Uint8Array(await (await ask(name)).arrayBuffer())).links.join(' ');
    expect(await links('agency')).toContain('https://northlight.example/call');
    expect(await links('agency')).not.toContain('citequotient');
    expect(await links('ours')).toContain('https://app.citequotient.com/sign-up');
  });

  it('never prints a notice, a page nobody shared or another site', async () => {
    for (const [name, reason] of [
      ['expired', 'the page holds no report'],
      ['unknown', 'the page answered HTTP 404'],
    ] as const) {
      const response = await ask(name);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'page', reason });
    }
    // Nor does a log line repeat a report's address.
    expect(log.join()).not.toContain('-report-link');
  });
});
