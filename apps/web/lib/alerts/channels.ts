import type { ChannelList } from './slack';

/*
 * How the settings ask for the Slack channels there are to choose from (step 14; F7-06), apart from React
 * so it can be tested. It runs in the browser.
 */

const NO_ANSWER = 'The channels could not be read. Try again in a few minutes.';

/** The list, or why there is none. */
export type ChannelAnswer = ChannelList | { readonly error: string };

export async function readChannels(href: string, get: typeof fetch = fetch): Promise<ChannelAnswer> {
  try {
    const response = await get(href, { cache: 'no-store' });
    const body = (await response.json()) as ChannelList & { readonly message?: unknown };
    if (response.ok) return { channels: body.channels, complete: body.complete };
    return { error: typeof body.message === 'string' ? body.message : NO_ANSWER };
  } catch {
    return { error: NO_ANSWER };
  }
}
