import type { Browser } from 'playwright-core';
import { createApp } from '../src/app';
import { launchChromium } from '../src/launch';
import { createPrinter } from '../src/printer';
import { startWebApp, type SharedLinks } from './web-app';

/*
 * A report's page and its PDF side by side: the built web app, a real browser, and the service's own
 * route in between, as the worker calls it.
 */

const RENDERER_TOKEN = 'r'.repeat(40);

/** A4 in points. */
const A4 = { width: 595, height: 842 };
/** What a sheet holds: A4 less the margins of the report's @page rule, at 96 dots an inch. */
export const SHEET = { width: 680, height: 1038 };

/** What a PDF from Chromium says about itself: its dictionaries are plain text. */
export function readPdf(bytes: Uint8Array) {
  const text = Buffer.from(bytes).toString('latin1');
  const every = (pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1] ?? '');
  // A title of plain letters is written as it is; one with any other character as UTF-16.
  const [plain = ''] = every(/\/Title \(((?:[^()\\]|\\.)*)\)/g);
  const [title = ''] = every(/\/Title <FEFF([0-9A-F]+)>/g);
  const elements = every(/\/S \/(\w+)/g);
  const sizes = [...new Set(every(/\/MediaBox \[([^\]]*)\]/g))].map((box) => box.split(' ').map(Number));
  return {
    pages: every(/\/Type \/Page\b(?!s)()/g).length,
    /** Every page is one sheet of A4. */
    a4: sizes.every(
      ([left, bottom, width, height]) =>
        left === 0 && bottom === 0 && Math.abs(width! - A4.width) < 1 && Math.abs(height! - A4.height) < 1,
    ),
    title: title ? Buffer.from(title, 'hex').swap16().toString('utf16le') : plain,
    fonts: new Set(every(/\/FontFamily \(([^)]*)\)/g).map((name) => name.replace(/ Light$/, ''))),
    images: every(/\/Subtype \/(Image)\b/g).length,
    links: every(/\/URI \(([^)]*)\)/g),
    /** How many elements of a kind it is tagged with, for screen readers. */
    count: (kind: string) => elements.filter((element) => element === kind).length,
    /** Everything in it that is written in plain letters: its details, its links, its fonts' names. */
    plain: text,
  };
}

/** The page as paper, before it is printed: what each sheet shows, and whether it fits. */
async function onPaper(browser: Browser, url: string) {
  const context = await browser.newContext({ viewport: SHEET });
  try {
    const page = await context.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.goto(url, { waitUntil: 'networkidle' });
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

/** The web app with these links behind it, and the PDF service that prints its pages. */
export async function printShop(shared: SharedLinks) {
  const app = await startWebApp(shared);
  const browser = await launchChromium('test');
  const printer = createPrinter({ appUrl: app.url, launch: () => Promise.resolve(browser) });
  const log: string[] = [];
  const service = createApp({
    env: { APP_ENV: 'test', RENDERER_TOKEN },
    printer,
    sendTestError: () => Promise.reject(new Error('unused')),
    reportError: (error) => void log.push(String(error)),
    log: (line) => void log.push(line),
  });
  return {
    /** The database functions the web app called, in order. */
    called: app.called,
    log,
    /** Asks the service for the PDF of the page at this path. */
    ask: (path: string): Promise<Response> =>
      Promise.resolve(
        service.request('/pdf', {
          method: 'POST',
          headers: { authorization: `Bearer ${RENDERER_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ path }),
        }),
      ),
    onPaper: (path: string) => onPaper(browser, `${app.url}${path}`),
    /** The page at this path as the web app sends it to a browser. */
    open: async (path: string) => {
      const response = await fetch(`${app.url}${path}`, { redirect: 'manual' });
      return { status: response.status, html: await response.text() };
    },
    close: async () => {
      await printer.close();
      await browser.close();
      await app.close();
    },
  };
}
export type PrintShop = Awaited<ReturnType<typeof printShop>>;
