import type { AppEnv } from '@cq/config';
import { chromium, type Browser, type LaunchOptions } from 'playwright-core';

const OPTIONS: LaunchOptions = {
  // On Linux, Chromium rounds each letter's width to whole dots unless told not to: text then runs
  // wider than its font is drawn, with uneven gaps, and a sheet takes more lines than on screen.
  args: ['--font-render-hinting=none'],
  // main.ts stops the browser itself, after the last print.
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
};

/**
 * Headless Chromium, the build that belongs to this Playwright: the service's image and CI install it.
 * On a developer's machine without it, the Chrome that is installed prints instead.
 */
export async function launchChromium(appEnv: AppEnv): Promise<Browser> {
  try {
    return await chromium.launch(OPTIONS);
  } catch (error) {
    if (appEnv === 'staging' || appEnv === 'production') throw error;
    return chromium.launch({ ...OPTIONS, channel: 'chrome' });
  }
}
