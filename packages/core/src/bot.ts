/**
 * The page fetcher's name, as robots.txt files and server logs see it (step 04 section 4.10,
 * SP-25). "CiteQuotient" is the working name (decision S01-10) until decision D1 names the
 * product and its domain; renaming the bot is this one constant. The web app's public `/bot` page
 * explains the fetcher and how to reach us.
 */
export const BOT_NAME = 'CiteQuotientBot';
export const BOT_VERSION = '1.0';
export const BOT_PAGE_PATH = '/bot';

/** `CiteQuotientBot/1.0 (+https://<domain>/bot)`: an honest user agent with a contact page. */
export function botUserAgent(appUrl: string): string {
  return `${BOT_NAME}/${BOT_VERSION} (+${botPageUrl(appUrl)})`;
}

/** The `/bot` page on the web app's public address. */
export function botPageUrl(appUrl: string): string {
  const url = new URL(appUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new RangeError('APP_URL must be a web address');
  return `${url.origin}${BOT_PAGE_PATH}`;
}
