import { EventEmitter } from 'node:events';
import { invoicePrintPath } from '@cq/billing';
import { agencyPath, reportLinkPath } from '@cq/core';
import type { Browser } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BYPASS_HEADER, createPrinter, isPrintable, type PrinterOptions } from '../src/printer';

/*
 * How the printer drives its browser, with a stand-in for it. What comes out of a real one is
 * checked on the real report page in report.print.test.ts.
 */

const APP = 'https://app.example.com';
const PATH = `/a/${'test-audit-report-token'.padEnd(43, '0')}`;
const PDF = new TextEncoder().encode('%PDF-1.4');

interface FakePage {
  readonly status?: number | null;
  readonly url?: string;
  readonly reports?: number;
  readonly goto?: () => Promise<never>;
  readonly pdf?: () => Promise<Uint8Array>;
}

type Handler = (route: unknown) => Promise<void>;

/** A browser whose pages answer as told; `log` is what was asked of it, in order. */
function fakeBrowser(page: FakePage = {}) {
  const log: string[] = [];
  const contexts: object[] = [];
  let handler: Handler | undefined;
  const events = new EventEmitter();
  const browser = Object.assign(events, {
    version: () => '159.0.0.0',
    close: () => {
      log.push('browser closed');
      events.emit('disconnected');
      return Promise.resolve();
    },
    newContext: (options: object) => {
      contexts.push(options);
      return Promise.resolve({
        route: (_: string, given: Handler) => {
          handler = given;
          return Promise.resolve();
        },
        newPage: () =>
          Promise.resolve({
            emulateMedia: (media: object) => {
              log.push(`media ${JSON.stringify(media)}`);
              return Promise.resolve();
            },
            goto: (address: string) => {
              log.push(`goto ${address}`);
              if (page.goto) return page.goto();
              return Promise.resolve(page.status === null ? null : { status: () => page.status ?? 200 });
            },
            url: () => page.url ?? `${APP}${PATH}`,
            locator: () => ({ count: () => Promise.resolve(page.reports ?? 1) }),
            evaluate: (run: () => void) => {
              log.push(run.name);
              return Promise.resolve();
            },
            pdf: (options: object) => {
              log.push(`pdf ${JSON.stringify(options)}`);
              return page.pdf ? page.pdf() : Promise.resolve(PDF);
            },
          }),
        close: () => {
          log.push('context closed');
          return Promise.resolve();
        },
      });
    },
  });
  /** What happens to a request the page makes: the headers it goes on with, or "aborted". */
  const request = async (url: string, headers: Record<string, string> = {}) => {
    let outcome: unknown = null;
    await handler!({
      request: () => ({ url: () => url, headers: () => headers }),
      abort: (reason: string) => {
        outcome = `aborted ${reason}`;
        return Promise.resolve();
      },
      continue: (options?: { headers: Record<string, string> }) => {
        outcome = options?.headers ?? 'as it is';
        return Promise.resolve();
      },
    });
    return outcome;
  };
  return { browser: browser as unknown as Browser, log, contexts, request };
}

function printer(browsers: ReturnType<typeof fakeBrowser>[], options: Partial<PrinterOptions> = {}) {
  const launch = vi.fn(() => {
    const next = browsers[launch.mock.calls.length - 1];
    return next ? Promise.resolve(next.browser) : Promise.reject(new Error('no such browser'));
  });
  return { launch, printer: createPrinter({ appUrl: APP, launch, ...options }) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what may be printed', () => {
  it('is an audit report at its public link, and nothing else', () => {
    expect(isPrintable(PATH)).toBe(true);
    for (const path of ['/', '/a/', `${PATH}0`, `${PATH}/pdf`, `${PATH}?print`, `/w${PATH}`, ` ${PATH}`])
      expect(isPrintable(path), path).toBe(false);
  });

  it('is a client report at its own link, under its agency’s name (step 13)', () => {
    const token = 'test-client-report-token'.padEnd(43, '0');
    expect(isPrintable(reportLinkPath(agencyPath('Northlight Digital'), token))).toBe(true);
    for (const path of [
      `/r/${token}`,
      `/r//${token}`,
      `/r/northlight/${token}/pdf`,
      `/r/north/light/${token}`,
      `/r/..%2f/${token}`,
      `/r/${'n'.repeat(41)}/${token}`,
      // The live view is a page to look at, not to print.
      `/live/northlight/${token}`,
    ])
      expect(isPrintable(path), path).toBe(false);
  });

  it('is an invoice of ours, at the address it has while it is printed (step 15)', () => {
    const token = 'test-invoice-token'.padEnd(43, '0');
    expect(isPrintable(invoicePrintPath(token))).toBe(true);
    for (const path of ['/i/', `/i/${token}/pdf`, `/i/${token}0`, `/i/INV-2026-27-0142`])
      expect(isPrintable(path), path).toBe(false);
  });
});

describe('a print', () => {
  it('opens the page as paper, without script, and lets its own page size stand', async () => {
    const chrome = fakeBrowser();
    const { printer: it } = printer([chrome]);
    expect(await it.print(PATH)).toEqual(PDF);
    expect(chrome.contexts).toEqual([
      { javaScriptEnabled: false, serviceWorkers: 'block', viewport: { width: 680, height: 1038 } },
    ]);
    expect(chrome.log).toEqual([
      'media {"media":"print"}',
      `goto ${APP}${PATH}`,
      'keepToOnePage',
      'pdf {"preferCSSPageSize":true,"printBackground":true,"tagged":true}',
      'context closed',
    ]);
  });

  it('loads from the web app only, and shows the bypass secret to nobody else', async () => {
    const chrome = fakeBrowser();
    const { printer: it } = printer([chrome], { bypass: 'bypass-secret' });
    await it.print(PATH);
    expect(await chrome.request(`${APP}${PATH}`, { accept: 'text/html' })).toEqual({
      accept: 'text/html',
      [BYPASS_HEADER]: 'bypass-secret',
    });
    for (const url of ['https://elsewhere.example/x.css', 'http://app.example.com/', `${APP}.evil.example/`])
      expect(await chrome.request(url), url).toBe('aborted blockedbyclient');

    const open = fakeBrowser();
    await printer([open]).printer.print(PATH);
    expect(await open.request(`${APP}/_next/static/a.css`)).toBe('as it is');
  });

  it('takes a report for a report, and nothing for one', async () => {
    const pages: [FakePage, string][] = [
      [{ status: 401 }, 'the page answered HTTP 401'],
      [{ status: 404 }, 'the page answered HTTP 404'],
      [{ status: null }, 'the page answered HTTP nothing'],
      [{ url: 'https://vercel.com/login' }, 'the page led somewhere else'],
      [{ reports: 0 }, 'the page holds no report'],
      [
        { goto: () => Promise.reject(new Error(`net::ERR_FAILED at ${APP}${PATH}`)) },
        'the page did not load',
      ],
    ];
    for (const [page, message] of pages) {
      const chrome = fakeBrowser(page);
      const { printer: it, launch } = printer([chrome]);
      await expect(it.print(PATH), message).rejects.toMatchObject({ failure: 'page', message });
      expect(chrome.log.at(-1)).toBe('context closed');
      // The browser is not to blame: the next print uses it again.
      await it.print(PATH).catch(() => undefined);
      expect(launch).toHaveBeenCalledTimes(1);
    }
  });

  it('waits its turn: one page at a time, in the order asked, whatever came of the one before', async () => {
    const finish: ((pdf: Uint8Array) => void)[] = [];
    const chrome = fakeBrowser({ pdf: () => new Promise((resolve) => finish.push(resolve)) });
    const { printer: it, launch } = printer([chrome]);
    const all = [it.print(PATH), it.print(PATH)];
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    expect(chrome.log.filter((line) => line.startsWith('goto'))).toHaveLength(1);
    finish[0]!(PDF);
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    finish[1]!(PDF);
    expect(await Promise.all(all)).toEqual([PDF, PDF]);
    expect(launch).toHaveBeenCalledTimes(1);
  });
});

describe('the browser', () => {
  it('is replaced after a print that hangs, which fails in time', async () => {
    const stuck = fakeBrowser({ pdf: () => new Promise(() => {}) });
    const fresh = fakeBrowser();
    const { printer: it, launch } = printer([stuck, fresh], { timeoutMs: 1_000 });
    const hanging = it.print(PATH);
    const waiting = it.print(PATH);
    const failed = expect(hanging).rejects.toMatchObject({
      failure: 'late',
      message: 'not printed within 1 seconds',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await failed;
    expect(await waiting).toEqual(PDF);
    expect(stuck.log).toContain('browser closed');
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('is replaced after it broke, and started again after one that did not start', async () => {
    const broken = fakeBrowser({ pdf: () => Promise.reject(new Error('Target closed')) });
    const { printer: it, launch } = printer([broken, fakeBrowser()]);
    await expect(it.print(PATH)).rejects.toMatchObject({
      failure: 'browser',
      message: 'the browser failed',
      cause: new Error('Target closed'),
    });
    expect(await it.print(PATH)).toEqual(PDF);
    expect(launch).toHaveBeenCalledTimes(2);

    const late = fakeBrowser();
    const starts = [() => Promise.reject(new Error('no such file')), () => Promise.resolve(late.browser)];
    const other = createPrinter({ appUrl: APP, launch: () => starts.shift()!() });
    await expect(other.print(PATH)).rejects.toMatchObject({ failure: 'browser' });
    expect(await other.print(PATH)).toEqual(PDF);
  });

  it('is closed when nothing was printed for a while, and started for the next print', async () => {
    const [first, second] = [fakeBrowser(), fakeBrowser()];
    const { printer: it, launch } = printer([first, second], { idleMs: 60_000 });
    expect(await it.version()).toBe('159.0.0.0');
    await vi.advanceTimersByTimeAsync(59_000);
    await it.print(PATH);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(first.log).not.toContain('browser closed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(first.log).toContain('browser closed');
    await it.print(PATH);
    expect(launch).toHaveBeenCalledTimes(2);
    await it.close();
    expect(second.log.at(-1)).toBe('browser closed');
  });

  it('that died by itself is not used again', async () => {
    const first = fakeBrowser();
    const { printer: it, launch } = printer([first, fakeBrowser()]);
    await it.print(PATH);
    first.browser.close().catch(() => undefined);
    expect(await it.print(PATH)).toEqual(PDF);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});
