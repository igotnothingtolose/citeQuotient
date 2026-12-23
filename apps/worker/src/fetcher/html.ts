import { cutText } from '@cq/core';
import { IMAGE_LINE, LINK_LINE } from '@cq/source-gaps';

/**
 * Reading a fetched page without a browser (step 04 section 4.10, SP-25): a small, forgiving HTML
 * parser, the main text in reader mode, the title and description, every JSON-LD block, and the
 * signs that a page is a bot challenge or renders only with scripts. Page text is data, never
 * instructions (F5-14): nothing here acts on what a page says.
 */

export interface HtmlElement {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: HtmlNode[];
  /** The unparsed content of script, style and other raw-text elements. */
  raw?: string;
}

export type HtmlNode = HtmlElement | string;

/** What the fetcher keeps from an HTML page. */
export interface ReadPage {
  readonly title: string | null;
  readonly description: string | null;
  /** `og:type`, lower-cased: `video.other` and the like mark a video page. */
  readonly ogType: string | null;
  /** The main text in reader mode: navigation, headers, footers, sidebars and banners left out. */
  readonly text: string;
  /**
   * What reader mode leaves out, one piece to a line: menus, comments, sidebars and footers, then what
   * the images say (`image: `) and where links lead (`link: `). Step 12 looks here before it says that
   * a page does not name somebody. Null when there is nothing.
   */
  readonly otherText: string | null;
  /** Every `application/ld+json` block that parses, as written (step 12 reads the schema types). */
  readonly jsonLd: readonly unknown[];
  /** Script elements that run code (JSON-LD and other data blocks are not counted). */
  readonly scripts: number;
}

const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
/** Elements whose content is never parsed as HTML: kept raw, or skipped. */
const RAW_TEXT = new Set([
  'script',
  'style',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'template',
  'svg',
  'math',
]);
/** Raw text with character references decoded. */
const RCDATA = new Set(['title', 'textarea']);
const HEAD_ONLY = new Set(['title', 'meta', 'link', 'script', 'style', 'base', 'noscript', 'template']);
/** Start tags that close an open paragraph, as browsers do. */
const CLOSES_P = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'dialog',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);
const P_SCOPE = new Set([
  'applet',
  'caption',
  'html',
  'table',
  'td',
  'th',
  'marquee',
  'object',
  'button',
  '#root',
]);
const LIST_SCOPE = new Set([
  'ul',
  'ol',
  'menu',
  'dl',
  'table',
  'td',
  'th',
  'body',
  'html',
  '#root',
  'section',
  'article',
  'nav',
  'aside',
  'header',
  'footer',
  'main',
]);
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const TABLE_PARTS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup']);
const CELL_SCOPE = new Set(['td', 'th', 'caption', 'table']);
/** Deeper nesting is flattened, so a hostile page cannot exhaust the stack. */
const MAX_DEPTH = 200;
const ONLY_P = new Set(['p']);
const ONLY_LI = new Set(['li']);
const DEFINITIONS = new Set(['dt', 'dd']);
const ONLY_TR = new Set(['tr']);
const ROW_SCOPE = new Set(['table', 'tbody', 'thead', 'tfoot']);
const CELLS = new Set(['td', 'th']);
const CELL_STOP = new Set(['tr', 'table']);
const ONLY_OPTION = new Set(['option']);
const OPTION_SCOPE = new Set(['select', 'datalist']);
const ONLY_A = new Set(['a']);
const NOTHING = new Set<string>();

function element(tag: string, attrs: Record<string, string> = {}): HtmlElement {
  return { tag, attrs, children: [] };
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function isLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

const closingPatterns = new Map<string, RegExp>();
function closingIndex(html: string, tag: string, from: number): number {
  let pattern = closingPatterns.get(tag);
  if (!pattern) {
    pattern = new RegExp(`</${tag}(?=[\\s/>])`, 'gi');
    closingPatterns.set(tag, pattern);
  }
  pattern.lastIndex = from;
  return pattern.exec(html)?.index ?? html.length;
}

/** Parses HTML the forgiving way browsers do, closely enough to read text and metadata. */
export function parseHtml(html: string): HtmlElement {
  const root = element('#root');
  const stack: HtmlElement[] = [root];
  const top = (): HtmlElement => stack[stack.length - 1] ?? root;
  const n = html.length;
  let i = 0;

  const addText = (value: string): void => {
    if (value) top().children.push(decodeEntities(value));
  };

  const popTo = (index: number): void => {
    stack.length = Math.max(1, index);
  };

  /** Closes the nearest open element named `tag`, looking no further than a `stop` element. */
  const closeOpen = (tags: ReadonlySet<string>, stop: ReadonlySet<string>): void => {
    for (let k = stack.length - 1; k > 0; k -= 1) {
      const tag = stack[k]?.tag ?? '';
      if (tags.has(tag)) {
        popTo(k);
        return;
      }
      if (stop.has(tag)) return;
    }
  };

  const openElement = (tag: string, attrs: Record<string, string>): HtmlElement | null => {
    if (tag === 'html' || tag === 'body' || tag === 'head') {
      const existing = stack.find((open) => open.tag === tag);
      if (existing) return null;
      if (tag === 'body') {
        const head = stack.findIndex((open) => open.tag === 'head');
        if (head > 0) popTo(head);
      }
    } else if (!HEAD_ONLY.has(tag)) {
      // Content leaves an unclosed <head> for the body, as a browser would.
      const head = stack.findIndex((open) => open.tag === 'head');
      if (head > 0) popTo(head);
    }
    if (CLOSES_P.has(tag)) closeOpen(ONLY_P, P_SCOPE);
    if (tag === 'li') closeOpen(ONLY_LI, LIST_SCOPE);
    if (tag === 'dt' || tag === 'dd') closeOpen(DEFINITIONS, LIST_SCOPE);
    if (tag === 'tr') closeOpen(ONLY_TR, ROW_SCOPE);
    if (tag === 'td' || tag === 'th') closeOpen(CELLS, CELL_STOP);
    if (tag === 'option' || tag === 'optgroup') closeOpen(ONLY_OPTION, OPTION_SCOPE);
    if (HEADINGS.has(tag) && HEADINGS.has(top().tag)) popTo(stack.length - 1);
    if (tag === 'a') closeOpen(ONLY_A, P_SCOPE);

    const created = element(tag, attrs);
    top().children.push(created);
    return created;
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      addText(html.slice(i));
      break;
    }
    if (lt > i) addText(html.slice(i, lt));
    const next = html.charCodeAt(lt + 1);

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
    } else if (next === 33 || next === 63) {
      // <!DOCTYPE ...>, <![CDATA[...]]> and <?...?> carry no text.
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? n : end + 1;
    } else if (next === 47) {
      const end = html.indexOf('>', lt + 2);
      const name = /^[a-zA-Z][^\s/>]*/.exec(html.slice(lt + 2, lt + 66))?.[0].toLowerCase();
      i = end === -1 ? n : end + 1;
      if (!name) continue;
      if (name === 'br') {
        top().children.push(element('br'));
      } else if (name !== 'html' && name !== 'body') {
        // A stray end tag never closes a table cell or table it is not inside.
        closeOpen(new Set([name]), TABLE_PARTS.has(name) ? NOTHING : CELL_SCOPE);
      }
    } else if (isLetter(next)) {
      // A start tag: its name, then attributes up to the closing `>` outside quotes.
      let j = lt + 1;
      while (j < n) {
        const code = html.charCodeAt(j);
        if (isSpace(code) || code === 47 || code === 62) break;
        j += 1;
      }
      const tag = html.slice(lt + 1, j).toLowerCase();
      const attrs: Record<string, string> = {};
      for (;;) {
        while (j < n && isSpace(html.charCodeAt(j))) j += 1;
        if (j >= n) break;
        const code = html.charCodeAt(j);
        if (code === 62) {
          j += 1;
          break;
        }
        if (code === 47) {
          j += 1;
          continue;
        }
        const nameStart = j;
        while (j < n) {
          const c = html.charCodeAt(j);
          if (isSpace(c) || c === 47 || c === 62 || (c === 61 && j > nameStart)) break;
          j += 1;
        }
        const name = html.slice(nameStart, j).toLowerCase();
        while (j < n && isSpace(html.charCodeAt(j))) j += 1;
        let value = '';
        if (html.charCodeAt(j) === 61) {
          j += 1;
          while (j < n && isSpace(html.charCodeAt(j))) j += 1;
          const quote = html.charCodeAt(j);
          if (quote === 34 || quote === 39) {
            const end = html.indexOf(quote === 34 ? '"' : "'", j + 1);
            value = html.slice(j + 1, end === -1 ? n : end);
            j = end === -1 ? n : end + 1;
          } else {
            const start = j;
            while (j < n && !isSpace(html.charCodeAt(j)) && html.charCodeAt(j) !== 62) j += 1;
            value = html.slice(start, j);
          }
        }
        if (!(name in attrs)) attrs[name] = decodeEntities(value);
      }
      i = j;

      const created = openElement(tag, attrs);
      if (RAW_TEXT.has(tag) || RCDATA.has(tag)) {
        const close = closingIndex(html, tag, i);
        const content = html.slice(i, close);
        if (created) {
          if (RCDATA.has(tag)) created.children.push(decodeEntities(content));
          else created.raw = content;
        }
        const end = close >= n ? -1 : html.indexOf('>', close);
        i = end === -1 ? n : end + 1;
      } else if (created && !VOID.has(tag) && stack.length < MAX_DEPTH) {
        stack.push(created);
      }
    } else {
      addText('<');
      i = lt + 1;
    }
  }
  return root;
}

// Reader mode -----------------------------------------------------------------------------------

const BLOCK = new Set([
  'address',
  'article',
  'blockquote',
  'body',
  'caption',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'tfoot',
  'thead',
  'tr',
  'ul',
]);
/** Never part of the main text. */
const ALWAYS_DROP = new Set([
  'head',
  'title',
  'meta',
  'link',
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'math',
  'canvas',
  'iframe',
  'object',
  'embed',
  'video',
  'audio',
  'map',
  'select',
  'button',
  'input',
  'textarea',
  'dialog',
  'nav',
  'aside',
  'footer',
  'xmp',
  'noembed',
  'noframes',
]);
const DROP_ROLES = new Set([
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'dialog',
  'alertdialog',
  'menu',
  'menubar',
  'toolbar',
]);
/** Class and id words that mark page furniture, as Mozilla's Readability uses them. */
const UNLIKELY =
  /-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|skyscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote|cookie|consent|newsletter|subscribe/i;
const MAYBE_CONTENT = /and|article|body|column|content|main|shadow/i;
const NEVER_UNLIKELY = new Set([
  '#root',
  'html',
  'body',
  'main',
  'article',
  'a',
  'table',
  'tbody',
  'tr',
  'td',
  'th',
]);
/** Containers dropped when they are mostly links: menus and link lists that escaped the rules above. */
const LINK_LIST_CANDIDATES = new Set(['div', 'section', 'ul', 'ol', 'dl', 'table', 'form', 'header']);

interface Stats {
  readonly text: number;
  readonly link: number;
  readonly links: number;
}

function collapsedLength(text: string): number {
  return text.replace(/\s+/g, ' ').trim().length;
}

function measure(node: HtmlElement, stats: Map<HtmlElement, Stats>): Stats {
  let text = 0;
  let link = 0;
  let links = 0;
  for (const child of node.children) {
    if (typeof child === 'string') {
      text += collapsedLength(child);
      continue;
    }
    if (ALWAYS_DROP.has(child.tag)) continue;
    const inner = measure(child, stats);
    text += inner.text;
    if (child.tag === 'a') {
      link += inner.text;
      links += inner.links + (child.attrs.href ? 1 : 0);
    } else {
      link += inner.link;
      links += inner.links;
    }
  }
  const result = { text, link, links };
  stats.set(node, result);
  return result;
}

function hidden(node: HtmlElement): boolean {
  const style = node.attrs.style ?? '';
  return (
    'hidden' in node.attrs ||
    node.attrs['aria-hidden'] === 'true' ||
    /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)
  );
}

function furniture(node: HtmlElement, insideContent: boolean, stats: Map<HtmlElement, Stats>): boolean {
  if (ALWAYS_DROP.has(node.tag) || hidden(node)) return true;
  if (node.tag === 'header' && !insideContent) return true;
  const role = (node.attrs.role ?? '').toLowerCase();
  if (DROP_ROLES.has(role)) return true;
  if (!NEVER_UNLIKELY.has(node.tag)) {
    const names = `${node.attrs.class ?? ''} ${node.attrs.id ?? ''}`;
    if (UNLIKELY.test(names) && !MAYBE_CONTENT.test(names)) return true;
  }
  if (LINK_LIST_CANDIDATES.has(node.tag)) {
    const own = stats.get(node);
    if (own && own.text > 0) {
      if (own.links >= 3 && own.link / own.text > 0.5) return true;
      // A form is kept only when it holds real content (some sites wrap a whole page in one).
      if (node.tag === 'form' && own.text < 500) return true;
    }
  }
  return false;
}

/** The text of an element in reader mode, one block per line; `read` gathers the elements it holds. */
function readerText(
  start: HtmlElement,
  stats: Map<HtmlElement, Stats>,
  read = new Set<HtmlElement>(),
): string {
  const lines: string[] = [];
  let line = '';
  /** The line has words. Looking through it at every cell would take for ever on a row without end. */
  let begun = false;
  const say = (text: string): void => {
    line += text;
    begun ||= /\S/.test(text);
  };
  const flush = (): void => {
    const cleaned = line.replace(/[\s\u00a0]+/g, ' ').trim();
    if (cleaned && !/^[-|\s]*$/.test(cleaned)) lines.push(cleaned);
    line = '';
    begun = false;
  };
  const walk = (node: HtmlNode, pre: boolean, insideContent: boolean): void => {
    if (typeof node === 'string') {
      if (!pre) {
        say(node);
        return;
      }
      const parts = node.split(/\r?\n/);
      parts.forEach((part, index) => {
        if (index > 0) flush();
        say(part);
      });
      return;
    }
    if (node !== start && furniture(node, insideContent, stats)) return;
    read.add(node);
    if (node.tag === 'br') {
      flush();
      return;
    }
    const block = BLOCK.has(node.tag);
    if (block) flush();
    if (node.tag === 'li') say('- ');
    if ((node.tag === 'td' || node.tag === 'th') && begun) line += ' | ';
    const content = insideContent || node.tag === 'article' || node.tag === 'main';
    for (const child of node.children) walk(child, pre || node.tag === 'pre', content);
    if (block) flush();
    else if (node.tag === 'td' || node.tag === 'th') line += ' ';
  };
  walk(start, false, start.tag === 'article' || start.tag === 'main');
  flush();
  return lines.join('\n');
}

function findAll(
  node: HtmlElement,
  test: (candidate: HtmlElement) => boolean,
  out: HtmlElement[] = [],
): HtmlElement[] {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (test(child)) out.push(child);
    if (!RAW_TEXT.has(child.tag)) findAll(child, test, out);
  }
  return out;
}

function textOf(node: HtmlElement): string {
  let out = '';
  for (const child of node.children) out += typeof child === 'string' ? child : textOf(child);
  return out;
}

/** The same question as whether `textOf` gives anything, answered at the first word. */
const hasWords = (node: HtmlElement): boolean =>
  node.children.some((child) => (typeof child === 'string' ? /\S/.test(child) : hasWords(child)));

function clean(value: string | undefined | null): string | null {
  const cleaned = (value ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
  return cleaned === '' ? null : cleaned;
}

interface MainText {
  readonly node: HtmlElement;
  readonly text: string;
}

/**
 * The main text: the page's `<main>` when it has one, else its one big `<article>`, else the body,
 * always without navigation, headers, footers, sidebars, banners, forms and link lists.
 */
function mainText(body: HtmlElement, stats: Map<HtmlElement, Stats>): MainText {
  const longest = (nodes: readonly HtmlElement[]): MainText | null => {
    let best: MainText | null = null;
    // One inside another was read with it, and says no more than it does.
    const read = new Set<HtmlElement>();
    for (const node of nodes) {
      if (read.has(node)) continue;
      const text = readerText(node, stats, read);
      if (text.length > (best?.text.length ?? 0)) best = { node, text };
    }
    return best;
  };
  const main = longest(
    findAll(body, (node) => node.tag === 'main' || (node.attrs.role ?? '').toLowerCase() === 'main'),
  );
  if (main) return main;
  const whole: MainText = { node: body, text: readerText(body, stats) };
  const article = longest(findAll(body, (node) => node.tag === 'article'));
  // Several short articles make a listing page, which reads best whole.
  return article && article.text.length >= whole.text.length * 0.5 ? article : whole;
}

// What reader mode leaves out ---------------------------------------------------------------------

/** Characters kept of the text left out, and of what images say and links lead to. */
const OTHER_TEXT_CHARS = 30_000;
const MARKS_CHARS = 5_000;
/** Never text a visitor reads. */
const CODE = new Set([
  'head',
  'title',
  'meta',
  'link',
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'math',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
]);
/** Furniture that stands on its own, beside the blocks reader mode knows. */
const PIECES = new Set(['nav', 'aside', 'footer', 'dialog', 'select', 'option', 'button', 'label', 'legend']);
const IMAGE_SOURCES = ['src', 'data-src', 'data-lazy-src', 'data-original', 'srcset', 'data-srcset'];

/**
 * The parts of a page its main text leaves out, for a reader who must not miss a name: the text of its
 * menus, comments, sidebars and footers, what its images say, and where its links lead.
 */
function leftOut(body: HtmlElement, main: HtmlElement, stats: Map<HtmlElement, Stats>): string | null {
  const lines = new Set<string>();
  const inTables = new Set<string>();
  const images = new Set<string>();
  const links = new Set<string>();
  let line = '';
  let begun = false;
  const flush = (): void => {
    const cleaned = clean(line);
    if (cleaned && !/^[-|\s]*$/.test(cleaned)) lines.add(cleaned);
    line = '';
    begun = false;
  };
  const walk = (node: HtmlElement, kept: boolean, insideContent: boolean, inTable: boolean): void => {
    const says = imageSays(node);
    if (says) (inTable ? inTables : images).add(says);
    if (node.tag === 'a') {
      const to = leadsTo(node);
      if (to) links.add(to);
    }
    if (CODE.has(node.tag)) return;
    if (node.tag === 'br') {
      if (!kept) flush();
      return;
    }
    const block = !kept && (BLOCK.has(node.tag) || PIECES.has(node.tag));
    if (block) flush();
    if (!kept && CELLS.has(node.tag) && begun) line += ' | ';
    const content = insideContent || node.tag === 'article' || node.tag === 'main';
    let before: HtmlNode | undefined;
    for (const child of node.children) {
      if (typeof child === 'string') {
        if (!kept) {
          line += child;
          begun ||= /\S/.test(child);
        }
      } else {
        // Menu links often have nothing between them.
        if (!kept && child.tag === 'a' && typeof before === 'object' && before.tag === 'a') line += ' ';
        const stays = child === main || (kept && !furniture(child, content, stats));
        if (stays !== kept) flush();
        walk(child, stays, child === main ? false : content, inTable || child.tag === 'table');
        if (stays !== kept) flush();
      }
      before = child;
    }
    if (block) flush();
  };
  walk(body, body === main, false, false);
  flush();
  const marks = (prefix: string, from: Iterable<string>): string[] =>
    within(
      [...from].map((mark) => `${prefix}${mark}`),
      MARKS_CHARS,
    );
  const all = [
    ...within([...lines], OTHER_TEXT_CHARS),
    ...marks(IMAGE_LINE, new Set([...inTables, ...images])),
    ...marks(LINK_LINE, links),
  ];
  return all.length > 0 ? all.join('\n') : null;
}

/** As many of the lines as fit, in their order; a line that is too long on its own is cut. */
function within(lines: readonly string[], chars: number): string[] {
  const kept: string[] = [];
  let left = chars;
  for (const line of lines) {
    if (left <= 0) break;
    kept.push(cutText(line, left));
    left -= line.length + 1;
  }
  return kept;
}

/** What an image, a drawing or a link without words says: its label and its file's name. */
function imageSays(node: HtmlElement): string | null {
  if (node.tag === 'img') {
    const parts = [clean(node.attrs.alt) ?? clean(node.attrs.title), fileName(node)];
    return short(clean(parts.filter((part) => part !== null).join(' · ')));
  }
  const label = short(clean(node.attrs['aria-label']));
  if (node.tag === 'svg') {
    const title = /<title(?:\s[^<>]{0,200})?>([^<]{1,200})<\/title/i.exec(node.raw ?? '')?.[1];
    return label ?? clean(title ? decodeEntities(title) : null);
  }
  const wordless =
    (node.attrs.role ?? '').toLowerCase() === 'img' ||
    ((node.tag === 'a' || node.tag === 'button') && !hasWords(node));
  return wordless ? label : null;
}

const short = (says: string | null): string | null => (says === null ? null : cutText(says, 200));

function fileName(image: HtmlElement): string | null {
  for (const name of IMAGE_SOURCES) {
    const source = (image.attrs[name] ?? '').trim().split(/[\s,]+/)[0] ?? '';
    const url = addressOf(source);
    if (!url) continue;
    // An image service's own address carries the picture's in it.
    const inner = addressOf(url.searchParams.get('url') ?? url.searchParams.get('src') ?? '');
    const file = decoded((inner ?? url).pathname.split('/').at(-1) ?? '');
    if (/\p{L}{3}/u.test(file.replace(/\.\w+$/, ''))) return cutText(file, 120);
  }
  return null;
}

/** Another site's name; for a link without words, its whole path too, where a logo's name may stand. */
function leadsTo(link: HtmlElement): string | null {
  const url = addressOf(link.attrs.href ?? '');
  if (!url) return null;
  const host = url.hostname === OWN_HOST ? '' : url.hostname.replace(/^www\./, '');
  const path = !hasWords(link) && url.pathname !== '/' ? cutText(decoded(url.pathname), 120) : '';
  return clean(host + path);
}

/** Stands for the page's own address, which this reader is not told. */
const OWN_HOST = 'page.invalid';

function addressOf(href: string): URL | null {
  if (href.trim() === '') return null;
  try {
    const url = new URL(href.trim(), `https://${OWN_HOST}/`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Reads an HTML page: title, description, `og:type`, reader-mode text, JSON-LD and script count. */
export function readHtml(html: string): ReadPage {
  const root = parseHtml(html);
  let title: string | null = null;
  let ogTitle: string | null = null;
  let description: string | null = null;
  let ogDescription: string | null = null;
  let ogType: string | null = null;
  const jsonLd: unknown[] = [];
  let scripts = 0;

  for (const node of findAll(root, (candidate) => ['title', 'meta', 'script'].includes(candidate.tag))) {
    if (node.tag === 'title') {
      title ??= clean(textOf(node));
    } else if (node.tag === 'meta') {
      const key = (node.attrs.property ?? node.attrs.name ?? '').toLowerCase();
      const content = clean(node.attrs.content);
      if (!content) continue;
      if (key === 'description') description ??= content;
      else if (key === 'og:description' || key === 'twitter:description') ogDescription ??= content;
      else if (key === 'og:title' || key === 'twitter:title') ogTitle ??= content;
      else if (key === 'og:type') ogType ??= content.toLowerCase();
    } else {
      const type = (node.attrs.type ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (type === 'application/ld+json') jsonLd.push(...parseJsonLd(node.raw ?? ''));
      else if (type === '' || type === 'module' || /javascript|ecmascript|jsx|babel/.test(type)) scripts += 1;
    }
  }

  const body = findAll(root, (node) => node.tag === 'body')[0] ?? root;
  const stats = new Map<HtmlElement, Stats>();
  measure(root, stats);
  const firstHeading = findAll(body, (node) => node.tag === 'h1')[0];
  const main = mainText(body, stats);
  return {
    title: title ?? ogTitle ?? (firstHeading ? clean(textOf(firstHeading)) : null),
    description: description ?? ogDescription,
    ogType,
    text: main.text,
    otherText: leftOut(body, main.node, stats),
    jsonLd,
    scripts,
  };
}

/**
 * One JSON-LD block. Publishers often wrap blocks in comments or CDATA, or leave raw line breaks
 * and trailing commas; a second, relaxed attempt forgives those. A block that still does not parse
 * is left out, as search engines leave it out.
 */
export function parseJsonLd(raw: string): unknown[] {
  const source = raw
    .trim()
    .replace(/^<!--/, '')
    .replace(/-->$/, '')
    .replace(/^(?:\/\/\s*)?<!\[CDATA\[/, '')
    .replace(/(?:\/\/\s*)?\]\]>$/, '')
    .trim();
  if (source === '') return [];
  const read = (json: string): unknown[] => {
    const block = JSON.parse(json) as unknown;
    return isShallow(block) ? [block] : [];
  };
  try {
    return read(source);
  } catch {
    // Fall through to the relaxed attempt.
  }
  const relaxed = source.replace(/\p{Cc}+/gu, ' ').replace(/,\s*([}\]])/g, '$1');
  try {
    return read(relaxed);
  } catch {
    return [];
  }
}

/** Real structured data is a few levels deep. JSON nested without end could not be written back. */
const JSON_LD_DEPTH = 100;

function isShallow(block: unknown): boolean {
  let level = [block];
  for (let depth = 0; depth < JSON_LD_DEPTH; depth += 1) {
    level = level.flatMap((value) =>
      typeof value === 'object' && value !== null ? (Object.values(value) as unknown[]) : [],
    );
    if (level.length === 0) return true;
  }
  return false;
}

// Bot challenges ---------------------------------------------------------------------------------

/**
 * Markers of the challenge and block pages bot defences serve (Cloudflare, DataDome, Imperva,
 * PerimeterX, Distil). Only markers that appear on challenge pages themselves are used, not the
 * scripts these services also add to ordinary pages.
 */
const CHALLENGE_MARKERS = [
  '<title>just a moment...</title>',
  'window._cf_chl_opt',
  'attention required! | cloudflare',
  'captcha-delivery.com',
  'incapsula incident id',
  'main-iframe" src="/_incapsula_resource',
  'id="px-captcha"',
  'pardon our interruption',
  'enable javascript and cookies to continue',
  'checking your browser before accessing',
];

/** Challenge pages are small; a long page that mentions these words is an ordinary page. */
const CHALLENGE_MAX_CHARS = 100_000;

/** True when a response is a bot challenge or block page rather than the page itself. */
export function looksLikeChallenge(headers: Readonly<Record<string, unknown>>, html: string): boolean {
  const mitigated = headers['cf-mitigated'];
  if (typeof mitigated === 'string' && mitigated.toLowerCase() === 'challenge') return true;
  if (html.length > CHALLENGE_MAX_CHARS) return false;
  const lower = html.toLowerCase();
  return CHALLENGE_MARKERS.some((marker) => lower.includes(marker));
}

/** The same test for text another service extracted (Content Parsing), which has no markup. */
export function looksLikeChallengeText(text: string): boolean {
  if (text.length > 2_000) return false;
  return /just a moment|verify(?:ing)? you are (?:a )?human|enable javascript and cookies|checking your browser|attention required/i.test(
    text,
  );
}

// Character references ----------------------------------------------------------------------------

const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200c',
  zwj: '\u200d',
  lrm: '\u200e',
  rlm: '\u200f',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  sbquo: '\u201a',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bdquo: '\u201e',
  dagger: '\u2020',
  Dagger: '\u2021',
  bull: '\u2022',
  hellip: '\u2026',
  permil: '\u2030',
  prime: '\u2032',
  Prime: '\u2033',
  lsaquo: '\u2039',
  rsaquo: '\u203a',
  euro: '\u20ac',
  trade: '\u2122',
  larr: '\u2190',
  uarr: '\u2191',
  rarr: '\u2192',
  darr: '\u2193',
  harr: '\u2194',
  minus: '\u2212',
  infin: '\u221e',
  ne: '\u2260',
  le: '\u2264',
  ge: '\u2265',
  check: '\u2713',
  cross: '\u2717',
  star: '\u2606',
  starf: '\u2605',
  OElig: '\u0152',
  oelig: '\u0153',
  Scaron: '\u0160',
  scaron: '\u0161',
  Yuml: '\u0178',
  fnof: '\u0192',
  circ: '\u02c6',
  tilde: '\u02dc',
};
LATIN1.split(' ').forEach((name, index) => {
  NAMED[name] = String.fromCodePoint(160 + index);
});

/** Code points 128–159 in a numeric reference mean their Windows-1252 characters, as browsers read them. */
const WINDOWS_1252: Record<number, number> = {
  128: 0x20ac,
  130: 0x201a,
  131: 0x0192,
  132: 0x201e,
  133: 0x2026,
  134: 0x2020,
  135: 0x2021,
  136: 0x02c6,
  137: 0x2030,
  138: 0x0160,
  139: 0x2039,
  140: 0x0152,
  142: 0x017d,
  145: 0x2018,
  146: 0x2019,
  147: 0x201c,
  148: 0x201d,
  149: 0x2022,
  150: 0x2013,
  151: 0x2014,
  152: 0x02dc,
  153: 0x2122,
  154: 0x0161,
  155: 0x203a,
  156: 0x0153,
  158: 0x017e,
  159: 0x0178,
};

/** Decodes numeric references and the common named ones; unknown names are left as written. */
export function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#[0-9]{1,8}|#[xX][0-9a-fA-F]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31})(;?)/g,
    (whole, body: string, semi: string) => {
      if (body.startsWith('#')) {
        const hex = body[1] === 'x' || body[1] === 'X';
        let code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
        code = WINDOWS_1252[code] ?? code;
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
        return String.fromCodePoint(code);
      }
      const named = NAMED[body];
      if (named === undefined) return whole;
      // Without a semicolon only the oldest names are references, as in browsers.
      if (!semi && !['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg'].includes(body)) return whole;
      return named;
    },
  );
}

// Character sets ----------------------------------------------------------------------------------

/**
 * Decodes a page as browsers do: a byte-order mark first, then the charset in the Content-Type
 * header, then a `<meta>` charset in the first 1,024 bytes, then UTF-8.
 */
export function decodeBody(body: Uint8Array, contentType: string | null): string {
  const label = bomCharset(body) ?? headerCharset(contentType) ?? metaCharset(body) ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

function bomCharset(body: Uint8Array): string | null {
  if (body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) return 'utf-8';
  if (body[0] === 0xfe && body[1] === 0xff) return 'utf-16be';
  if (body[0] === 0xff && body[1] === 0xfe) return 'utf-16le';
  return null;
}

function headerCharset(contentType: string | null): string | null {
  return /charset\s*=\s*["']?([\w.:+-]+)/i.exec(contentType ?? '')?.[1]?.toLowerCase() ?? null;
}

function metaCharset(body: Uint8Array): string | null {
  const head = new TextDecoder('latin1').decode(body.subarray(0, 1024));
  const label = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:+-]+)/i.exec(head)?.[1]?.toLowerCase() ?? null;
  // A page that claims UTF-16 in a meta tag is read as UTF-8, as browsers do.
  return label?.startsWith('utf-16') ? 'utf-8' : label;
}
