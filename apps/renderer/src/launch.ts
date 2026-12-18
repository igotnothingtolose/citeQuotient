import type { AppEnv } from '@cq/config';
import { chromium, type Browser, type LaunchOptions } from 'playwright-core';

/** main.ts stops the browser itself, after the last print. */
const OPTIONS: LaunchOptions = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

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
