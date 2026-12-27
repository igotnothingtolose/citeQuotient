import type { Browser, Route } from 'playwright-core';

/**
 * Prints a report page of the web app to PDF (step 10 section 4.5, step 13 section 4.5; SP-28): the
 * address a prospect or a client opens, in headless Chromium, with the page's own print styles and fonts.
 *
 * The browser runs no script, so a print is never counted as a view, and it loads nothing from
 * anywhere but the web app. A report's address is a secret: no message here repeats it.
 */

/**
 * The pages that may be printed: an audit report at its public link (`auditLinkPath`), a client report at
 * its own, under its agency's name (`reportLinkPath`), and one of our invoices, whose address opens only
 * while it is being printed (`invoicePrintPath`).
 */
const PRINTABLE = [
  /^\/a\/[A-Za-z0-9_-]{43}$/,
  /^\/r\/[a-z0-9-]{1,40}\/[A-Za-z0-9_-]{43}$/,
  /^\/i\/[A-Za-z0-9_-]{43}$/,
];

export const isPrintable = (path: string): boolean => PRINTABLE.some((pattern) => pattern.test(path));

/** What a report puts around its sheets, so that a notice or a sign-in page is never taken for one. */
const REPORT = '[data-printable]';

/** The width A4 leaves between the report's margins, 180 mm, at 96 dots to the inch. */
const PAPER = { width: 680, height: 1038 };

/** A sheet too tall for its page is made smaller, down to this much of its size. */
const SMALLEST = 0.8;

/** The header that lets us past Vercel's protection of preview deployments, which staging is one of. */
export const BYPASS_HEADER = 'x-vercel-protection-bypass';

/** A print takes a second or two; one that takes this long is stuck. */
export const PRINT_TIMEOUT_MS = 30_000;
/** An unused browser is closed after this long: it holds a few hundred megabytes, which Railway bills. */
export const IDLE_MS = 5 * 60_000;

/**
 * - `page`: the web app did not answer with a report;
 * - `late`: the print did not end in time;
 * - `browser`: the browser did not start, or failed.
 */
export type PrintFailure = 'page' | 'late' | 'browser';

/** A print that failed, in words that can be logged. */
export class PrintError extends Error {
  constructor(
    readonly failure: PrintFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'PrintError';
  }
}

/**
 * Runs in the page: a sheet (`data-sheet`) with more on it than its page holds, such as one whose
 * answers are full of long names, is made just small enough, so that "Page 2 of 6" is the second page
 * of six. Its least height is its page's. Lines break elsewhere at another size, so a sheet made
 * smaller is measured again.
 */
function keepToOnePage(smallest: number): void {
  for (const sheet of document.querySelectorAll<HTMLElement>('[data-sheet]')) {
    const room = Number.parseFloat(getComputedStyle(sheet).minHeight);
    let zoom = 1;
    while (zoom > smallest) {
      const height = sheet.getBoundingClientRect().height;
      if (!(height > room + 0.5)) break;
      zoom = Math.max(smallest, Math.min((zoom * room) / height, zoom - 0.005));
      sheet.style.zoom = String(zoom);
      sheet.style.minHeight = `${room / zoom}px`;
    }
  }
}

export interface PrinterOptions {
  /** The web app's address: the only place a page is opened on or loads from. */
  readonly appUrl: string;
  readonly launch: () => Promise<Browser>;
  /** Vercel's secret for automation, where the web app is a protected preview. */
  readonly bypass?: string | undefined;
  readonly timeoutMs?: number;
  readonly idleMs?: number;
}

export interface Printer {
  /** The page at this path as a PDF, or a `PrintError`. One page at a time, in the order asked. */
  print(path: string): Promise<Uint8Array>;
  /** Starts the browser and names its version. */
  version(): Promise<string>;
  close(): Promise<void>;
}

export function createPrinter(options: PrinterOptions): Printer {
  const { origin } = new URL(options.appUrl);
  const { launch, bypass, timeoutMs = PRINT_TIMEOUT_MS, idleMs = IDLE_MS } = options;
  let running: Promise<Browser> | null = null;
  let idle: NodeJS.Timeout | undefined;
  let last: Promise<unknown> = Promise.resolve();

  /** The running browser, or a new one when there is none or it has died. */
  function browser(): Promise<Browser> {
    clearTimeout(idle);
    if (running) return running;
    const started = launch();
    const forget = () => {
      if (running === started) running = null;
    };
    started.then((it) => it.once('disconnected', forget), forget);
    running = started;
    return started;
  }

  async function stop(): Promise<void> {
    clearTimeout(idle);
    const stopping = running;
    running = null;
    const started = await stopping?.catch(() => null);
    await started?.close().catch(() => undefined);
  }

  function rest(): void {
    clearTimeout(idle);
    idle = setTimeout(() => void stop(), idleMs);
    idle.unref();
  }

  const onlyTheApp = (route: Route): Promise<void> => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) return route.abort('blockedbyclient');
    return route.continue(
      bypass === undefined ? undefined : { headers: { ...request.headers(), [BYPASS_HEADER]: bypass } },
    );
  };

  async function printPage(path: string): Promise<Uint8Array> {
    const context = await (
      await browser()
    ).newContext({ javaScriptEnabled: false, serviceWorkers: 'block', viewport: PAPER });
    try {
      await context.route('**/*', onlyTheApp);
      const page = await context.newPage();
      // Paper's styles before the page loads, so a font that only paper uses is there when it prints.
      await page.emulateMedia({ media: 'print' });
      const address = `${origin}${path}`;
      const response = await page
        .goto(address, { waitUntil: 'networkidle', timeout: timeoutMs })
        .catch((cause: unknown) => {
          throw new PrintError('page', 'the page did not load', { cause });
        });
      if (response?.status() !== 200)
        throw new PrintError('page', `the page answered HTTP ${response?.status() ?? 'nothing'}`);
      if (page.url() !== address) throw new PrintError('page', 'the page led somewhere else');
      if ((await page.locator(REPORT).count()) === 0)
        throw new PrintError('page', 'the page holds no report');
      await page.evaluate(keepToOnePage, SMALLEST);
      return await page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true });
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  async function printNow(path: string): Promise<Uint8Array> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PrintError('late', `not printed within ${timeoutMs / 1_000} seconds`)),
        timeoutMs,
      );
    });
    try {
      return await Promise.race([printPage(path), late]);
    } catch (error) {
      if (error instanceof PrintError && error.failure === 'page') throw error;
      // A browser that is stuck or broken is not used again: the next print starts a new one.
      void stop();
      throw error instanceof PrintError
        ? error
        : new PrintError('browser', 'the browser failed', { cause: error });
    } finally {
      clearTimeout(timer);
      rest();
    }
  }

  return {
    print(path) {
      const mine = last.then(() => printNow(path));
      last = mine.catch(() => undefined);
      return mine;
    },
    async version() {
      const started = await browser();
      rest();
      return started.version();
    },
    close: stop,
  };
}
