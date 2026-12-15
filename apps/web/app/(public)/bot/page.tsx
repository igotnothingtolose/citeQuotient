import { BOT_NAME, BOT_VERSION, botUserAgent } from '@cq/core';
import { PRODUCT } from '@cq/ui';
import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: BOT_NAME };

/** The full user agent when APP_URL names this site; otherwise its first part. */
function userAgent(): string | null {
  const appUrl = process.env.APP_URL?.trim();
  if (!appUrl) return null;
  try {
    return botUserAgent(appUrl);
  } catch {
    return null;
  }
}

/**
 * The page the page fetcher's user agent links to (step 04 section 4.10, SP-25): what it reads, how
 * it behaves, how to stop it, and how to reach us. Site owners arrive here from their logs, so it is
 * public.
 */
export default function BotPage() {
  const agent = userAgent();
  return (
    <article className="card">
      <h1>{BOT_NAME}</h1>
      <p className="muted mt8">The page reader of {PRODUCT.name}.</p>

      <section>
        <h2>What it is</h2>
        <p>
          {PRODUCT.name} shows brands and agencies how AI answer engines such as ChatGPT, Gemini and Google’s
          AI Overviews talk about them. {BOT_NAME} reads the public pages our customers ask about: their own
          websites, and the pages those AI answers cite as sources.
        </p>
      </section>

      <section>
        <h2>How to recognise it</h2>
        <p>Its requests carry this user agent:</p>
        <p className="mono mt8">
          {agent ?? `${BOT_NAME}/${BOT_VERSION}`}
          {agent ? null : <span className="muted"> followed by the address of this page</span>}
        </p>
      </section>

      <section>
        <h2>How it behaves</h2>
        <ul>
          <li>It reads your robots.txt first and follows it, and keeps it for up to 24 hours.</li>
          <li>
            It makes plain requests. It never fills in forms, signs in or sends cookies, and it skips anything
            behind a login.
          </li>
          <li>It reads at most 2 MB of a page, follows at most 5 redirects and gives up after 10 seconds.</li>
          <li>Once it has read a page, it keeps it for up to 30 days rather than reading it again.</li>
          <li>It notes PDFs and video files by their type, without downloading them.</li>
        </ul>
      </section>

      <section>
        <h2>When a page turns it away</h2>
        <p>
          If a page answers with “403 Forbidden” or a bot check, we may ask DataForSEO’s Content Parsing
          service to read that public page once with its own crawler. We do this only for pages your
          robots.txt lets {BOT_NAME} read, and never for pages behind a login.
        </p>
      </section>

      <section>
        <h2>How to stop it</h2>
        <p>Add these lines to your robots.txt. It sees the change within 24 hours.</p>
        <pre className="mono mt8">{`User-agent: ${BOT_NAME}\nDisallow: /`}</pre>
        <p className="mt8">
          The same rule also stops the Content Parsing reads above, since we ask for those only when your
          robots.txt allows {BOT_NAME}.
        </p>
      </section>

      <section>
        <h2>Contact</h2>
        <p>
          Questions, or a problem with how it reads your site? <Link href="/contact">Contact us</Link>.
        </p>
      </section>
    </article>
  );
}
