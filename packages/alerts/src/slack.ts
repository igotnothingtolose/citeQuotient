import { plural } from '@cq/audit';
import { cutText } from '@cq/core';
import type { AlertMessage, MessageItem } from './message';
import { INBOX_PATH } from './words';

/**
 * A message as Slack takes it (F7-06): one section per alert, and the same words as plain text for
 * notifications. Links are plain links: a button would need our server to answer Slack at every click.
 */

/** Slack's limits: 3,000 characters in a section. Fifty blocks are never reached with 20 alerts. */
const SECTION_CHARS = 3000;
const FALLBACK_CHARS = 3000;

export interface SlackContent {
  /** Shown in notifications, and by clients that show no blocks. */
  readonly text: string;
  readonly blocks: readonly Readonly<Record<string, unknown>>[];
}

/** The three characters Slack reads as its own: a client's name must never become a link or a mention. */
export const slackEscape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Its own marks (*bold*, _italic_, `code`) lose their meaning beside a zero-width space. */
const plain = (text: string): string => slackEscape(text).replace(/[*_~`]/g, (mark) => `\u200B${mark}\u200B`);

const link = (url: string, label: string): string => `<${slackEscape(url)}|${slackEscape(label)}>`;

const section = (text: string): Readonly<Record<string, unknown>> => ({
  type: 'section',
  text: { type: 'mrkdwn', text: cutText(text, SECTION_CHARS), verbatim: true },
});
const context = (text: string): Readonly<Record<string, unknown>> => ({
  type: 'context',
  elements: [{ type: 'mrkdwn', text: cutText(text, SECTION_CHARS), verbatim: true }],
});

export function slackContent(
  message: AlertMessage,
  to: { readonly appUrl: string; readonly workspace: string },
): SlackContent {
  const at = (path: string): string => `${to.appUrl}${path}`;
  const inbox = at(`/w/${to.workspace}${INBOX_PATH}`);
  const itemText = (item: MessageItem): string => {
    const said = `*${plain(item.head)}*\n${plain(item.text)}${item.ask ? ` *${plain(item.ask)}*` : ''}`;
    const links = item.links.map(({ label, path }) => link(at(path), label)).join('  ·  ');
    // What is too long loses its end, and never a link.
    return `${cutText(said, SECTION_CHARS - links.length - 1)}\n${links}`;
  };
  return {
    text: cutText(
      slackEscape(
        [message.intro, ...message.items.map((item) => `${item.head}: ${item.text}`)]
          .filter(Boolean)
          .join('\n'),
      ),
      FALLBACK_CHARS,
    ),
    blocks: [
      ...(message.intro ? [section(plain(message.intro))] : []),
      ...message.items.map((item) => section(itemText(item))),
      ...(message.more > 0
        ? [section(link(inbox, `${plural(message.more, 'more alert')} in your inbox`))]
        : []),
      context(
        [message.basis ? plain(message.basis) : null, link(inbox, 'Manage alerts')].filter(Boolean).join(' '),
      ),
    ],
  };
}
